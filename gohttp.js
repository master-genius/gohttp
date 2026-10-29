'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { URL, URLSearchParams } = require('node:url');
const BodyMaker = require('./bodymaker.js');
const { pickTlsOptions } = require('./tlsopts.js');
const { downloadFilename, createUniqueFile } = require('./dlname.js');
const { MAX_REDIRECTS, isRedirectStatus, checkMode, redirectError, nextMethod, cleanHeaders, resolveLocation } = require('./redirect.js');

// --------------------------------------------------------------------------
// 内部工具函数：替代 fmtpath.js
// 逻辑：格式化前缀，确保以 '/' 开头，且不以 '/' 结尾 (除非是根路径，则返回空字符串用于拼接)
// --------------------------------------------------------------------------
function formatPrefix(p) {
  if (typeof p !== 'string') return '';
  // 移除末尾的 /
  p = p.replace(/\/+$/, '');
  
  if (p.length === 0) return '';
  
  // 确保开头有 /
  if (p[0] !== '/') p = '/' + p;
  
  return p;
}

// --------------------------------------------------------------------------
// 1. 全局连接池管理
// --------------------------------------------------------------------------
const agentOptions = {
  keepAlive: true,
  keepAliveMsecs: 1000,
  maxSockets: 1024,
  maxFreeSockets: 256,
  timeout: 60000
};

const globalHttpAgent = new http.Agent(agentOptions);
const globalHttpsAgent = new https.Agent(agentOptions);
const globalInsecureAgent = new https.Agent({
  ...agentOptions,
  rejectUnauthorized: false
});

// 当前请求的完整地址（相对 Location 以它为基准，也用于 res.url）
function urlOf(o) {
  return `${o.protocol || 'http:'}//${o.hostname || o.host || 'localhost'}${o.port ? ':' + o.port : ''}${o.path || '/'}`;
}

function finish(res, o, redirected) {
  if (res !== null && typeof res === 'object') {
    res.url = urlOf(o);
    res.redirected = redirected;
  }
  return res;
}

// --------------------------------------------------------------------------
// 2. GoHttp 主类
// --------------------------------------------------------------------------
class GoHttp {
  constructor(options = {}) {
    if (!(this instanceof GoHttp)) { return new GoHttp(options); }

    this.config = {
      cert: '',
      key: '',
      verifyCert: true,
      ...options
    };

    // 证书类选项（cert/key/ca/pfx/passphrase）：路径、PEM 文本、Buffer 均可，路径写错立即抛出
    this._tls = pickTlsOptions(this.config);

    this.bodymaker = new BodyMaker(options);

    this.maxBody = 100 * 1024 * 1024
  }

  parseUrl(urlStr) {
    if (urlStr.startsWith('unix:')) {
      const sockarr = urlStr.split('.sock');
      return {
        protocol: 'http:',
        socketPath: `${sockarr[0].substring(5)}.sock`,
        path: sockarr[1] || '/',
        hostname: 'unix',
        headers: {},
        method: 'GET'
      };
    }

    try {
      const u = new URL(urlStr);
      const opts = {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        pathname: u.pathname,
        search: u.search,
        hash: u.hash,
        method: 'GET',
        headers: {}
      };

      if (u.protocol === 'https:') {
        Object.assign(opts, this._tls);
        if (!this.config.verifyCert) opts.rejectUnauthorized = false;
      }
      return opts;
    } catch (err) {
      throw new Error(`Invalid URL: ${urlStr}`);
    }
  }

  _mergeQuery(opts, queryData) {
    if (!queryData) return;
    
    // 替代 qs.js：使用原生 URLSearchParams
    let qstr = '';
    if (typeof queryData === 'object') {
      qstr = new URLSearchParams(queryData).toString();
    } else {
      qstr = String(queryData);
    }

    if (!qstr) return;
    const separator = opts.path.includes('?') ? '&' : '?';
    opts.path += separator + qstr;
  }

  async request(url, options = null) {
    let opts;
    if (typeof url === 'string') {
      opts = this.parseUrl(url);
    } else if (typeof url === 'object' && url !== null) {
      opts = { ...url };
      if (!opts.path && opts.pathname) opts.path = opts.pathname;
      if (opts.protocol === 'https:') opts = { ...this._tls, ...opts };
    } else {
      throw new Error('url must be a string or object');
    }

    if (opts.timeout === undefined) opts.timeout = 35000;

    if (options && typeof options === 'object') {
      if (options.headers) opts.headers = { ...opts.headers, ...options.headers };
      if (options.query) this._mergeQuery(opts, options.query);
      for (let k in options) {
        if (k !== 'headers' && k !== 'query') opts[k] = options[k];
      }
    }

    // 单次请求传入的证书选项同样支持路径 / PEM 文本 / Buffer
    Object.assign(opts, pickTlsOptions(opts));

    // 单次请求的 verifyCert 与实例选项同义且优先于实例设置；Node 只认 rejectUnauthorized，这里转成它
    const perRequestVerify = opts.verifyCert !== undefined && opts.verifyCert !== null;
    if (perRequestVerify && opts.protocol === 'https:') opts.rejectUnauthorized = !!opts.verifyCert;

    // redirect：follow（默认）/ manual / error，写错在发请求之前就报错
    opts.redirect = checkMode(opts.redirect);

    if (!opts.headers) opts.headers = {};

    const method = (opts.method || 'GET').toUpperCase();
    opts.method = method;

    const postState = { isPost: false, bodyStream: null, rebuild: null };

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && (opts.body || opts.rawBody)) {
      postState.isPost = true;
      let contentType = opts.headers['content-type'] || '';

      // 优先处理 rawBody，如果提供了 rawBody 则直接使用它
      if (opts.rawBody) {
        let buf = Buffer.isBuffer(opts.rawBody) ? opts.rawBody : Buffer.from(opts.rawBody);
        if (!contentType.includes('multipart')) {
          opts.headers['content-length'] = buf.length;
        }
        postState.bodyStream = buf;
      }
      // 处理 multipart/form-data，仅当没有 rawBody 时才检查 body.files
      else if (contentType.includes('multipart/form-data') || (opts.body && opts.body.files)) {
        const boundary = this.bodymaker.generateBoundary();
        const length = await this.bodymaker.calculateLength(opts.body, boundary);

        opts.headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
        opts.headers['content-length'] = length;
        postState.bodyStream = this.bodymaker.makeUploadStream(opts.body, boundary);
        // 文件是按路径读取的，307 / 308 需要重发时可以重新生成一个同样的流
        postState.rebuild = () => this.bodymaker.makeUploadStream(opts.body, boundary);
      }
      else if (contentType === 'application/x-www-form-urlencoded') {
        // 替代 qs.js
        const payload = new URLSearchParams(opts.body).toString();
        const buf = Buffer.from(payload);
        opts.headers['content-length'] = buf.length;
        postState.bodyStream = buf;
      }
      else {
        let buf;
        if (Buffer.isBuffer(opts.body)) {
          buf = opts.body;
        } else if (typeof opts.body === 'object') {
          if (!contentType) opts.headers['content-type'] = 'application/json';
          buf = Buffer.from(JSON.stringify(opts.body));
        } else {
          buf = Buffer.from(String(opts.body));
        }

        if (!contentType.includes('multipart')) {
          opts.headers['content-length'] = buf.length;
        }
        postState.bodyStream = buf;
      }
    }

    const ownAgent = !opts.agent;
    if (ownAgent) opts.agent = this._pickAgent(opts, perRequestVerify);

    const isDownload = !!opts.isDownload; // 字符串地址 + options、或对象地址（connect().download）都会落到 opts 上
    const res = await (isDownload ? this._coreDownload(opts, postState) : this._coreRequest(opts, postState));

    // 绝大多数请求走这里：不是重定向（或 manual）就直接返回
    if (opts.redirect === 'manual' || !res || !isRedirectStatus(res.status)) return finish(res, opts, false);
    return this._followRedirects(res, opts, postState, isDownload, ownAgent, perRequestVerify);
  }

  _pickAgent(opts, perRequestVerify) {
    if (opts.protocol !== 'https:') return globalHttpAgent;
    const insecure = perRequestVerify
      ? !opts.verifyCert
      : (!this.config.verifyCert || opts.rejectUnauthorized === false);
    return insecure ? globalInsecureAgent : globalHttpsAgent;
  }

  // 自动跟随重定向。最多 MAX_REDIRECTS 次，第 4 次仍是重定向就报错。
  // 没有可用 Location 的 3xx 无法跟随，原样返回；下载则按失败处理
  async _followRedirects(res, opts, postState, isDownload, ownAgent, perRequestVerify) {
    let hops = 0;
    for (;;) {
      if (opts.redirect === 'error') {
        throw redirectError('ERR_REDIRECT', `Redirect not allowed: ${res.status}`, res.status);
      }
      let base = null;
      try { base = new URL(urlOf(opts)); } catch (e) { /* 地址无法解析，按无法跟随处理 */ }
      const target = base && resolveLocation(base, res.headers.location);
      if (!target) {
        if (isDownload) throw new Error(`Download failed: ${res.status}`);
        return finish(res, opts, hops > 0);
      }
      if (hops >= MAX_REDIRECTS) {
        throw redirectError('ERR_TOO_MANY_REDIRECTS', `Too many redirects (max ${MAX_REDIRECTS})`, res.status);
      }
      const next = this._nextHop(opts, postState, res.status, base, target, ownAgent, perRequestVerify);
      hops++;
      opts = next.opts;
      postState = next.postState;
      res = await (isDownload ? this._coreDownload(opts, postState) : this._coreRequest(opts, postState));
      if (!res || !isRedirectStatus(res.status)) return finish(res, opts, true);
    }
  }

  // 生成下一跳的请求参数
  _nextHop(opts, postState, status, base, target, ownAgent, perRequestVerify) {
    const crossOrigin = target.origin !== base.origin;
    const method = nextMethod(status, opts.method);
    const dropBody = method !== opts.method;
    const hasBody = postState.isPost && !!postState.bodyStream;
    const isStream = hasBody && typeof postState.bodyStream.pipe === 'function';

    const o = { ...opts, method, headers: cleanHeaders(opts.headers, dropBody, crossOrigin) };
    o.protocol = target.protocol;
    o.hostname = target.hostname;
    o.port = target.port;
    o.path = target.pathname + target.search;
    o.pathname = target.pathname;
    o.search = target.search;
    o.hash = target.hash;
    if (crossOrigin) {
      delete o.socketPath;
      delete o.auth;
      delete o.servername;
    }
    if (target.protocol === 'https:') {
      if (opts.protocol !== 'https:') {
        // 从 http 跳到 https：补上实例级的证书选项，规则与 parseUrl 一致
        Object.assign(o, { ...this._tls, ...o });
        if (!this.config.verifyCert && o.rejectUnauthorized === undefined) o.rejectUnauthorized = false;
      }
      if (perRequestVerify) o.rejectUnauthorized = !!o.verifyCert;
    }
    if (ownAgent || target.protocol !== opts.protocol) o.agent = this._pickAgent(o, perRequestVerify);

    let nextPost = { isPost: false, bodyStream: null, rebuild: null };
    if (hasBody && !dropBody) {
      nextPost = isStream
        ? { isPost: true, bodyStream: postState.rebuild(), rebuild: postState.rebuild }
        : postState; // Buffer 可以原样重发
    }
    // 旧的上传流不再使用，关掉它，避免文件句柄一直占着
    if (isStream && typeof postState.bodyStream.destroy === 'function') postState.bodyStream.destroy();
    return { opts: o, postState: nextPost };
  }

  _coreRequest(opts, postState) {
    const lib = (opts.protocol === 'https:') ? https : http;

    return new Promise((resolve, reject) => {
      const req = lib.request(opts, (res) => {
        // 检查是否为SSE响应
        const contentType = res.headers['content-type'] || '';
        const isSSE = contentType.includes('text/event-stream') ||
                     (contentType.includes('text/plain') && opts.sse && res.statusCode < 300);

        // 如果指定了sseCallback且是SSE响应，则使用流式处理
        if (opts.sseCallback && isSSE && !((opts.redirect === 'follow' || opts.redirect === 'error') && isRedirectStatus(res.statusCode))) {
          if (opts.encoding) res.setEncoding(opts.encoding);

          let sse_options = {headers: res.headers, status: res.statusCode};

          res.on('data', (chunk) => {
            opts.sseCallback(chunk, sse_options);
          });

          res.on('end', () => {
            opts.sseCallback(null, sse_options); // 通知结束
            resolve({
              status: res.statusCode,
              headers: res.headers,
              ok: res.statusCode >= 200 && res.statusCode < 300,
              error: null,
              timeout: false,
              text: () => '', // SSE模式下不返回文本内容
              json: () => {}, // SSE模式下不返回JSON
              blob: () => Buffer.alloc(0) // SSE模式下不返回blob
            });
          });

          // 流异常终止（连接被重置等）一律 reject，回调不再收到 null：null 只表示正常结束
          res.on('error', (err) => reject(err));
        } else {
          // 传统处理方式：data 始终是 Buffer（不在此 setEncoding，否则 chunk 变字符串会使 Buffer.concat 抛错）
          const chunks = [];
          let totalLen = 0;

          res.on('data', (chunk) => {
            chunks.push(chunk);
            totalLen += chunk.length;
            // 限制最大 500MB
            if (totalLen > this.maxBody) {
               req.destroy();
               reject(new Error('Response body too large'));
            }
          });

          res.on('end', () => {
            const dataBuf = Buffer.concat(chunks, totalLen);
            const ret = {
              status: res.statusCode,
              headers: res.headers,
              data: dataBuf,
              length: totalLen,
              ok: res.statusCode >= 200 && res.statusCode < 300,
              error: null,
              timeout: false,
              text: (encoding = opts.encoding || 'utf8') => dataBuf.toString(encoding),
              json: (encoding = opts.encoding || 'utf8') => JSON.parse(dataBuf.toString(encoding)),
              blob: () => dataBuf
            };
            resolve(ret);
          });

          res.on('error', (err) => resolve({ ok: false, error: err, status: 0 }));
        }
      });

      if (opts.timeout) {
        req.setTimeout(opts.timeout, () => {
          if (opts.sseCallback) {
            // 流式请求超时按异常处理：先 reject（带 code 和 timeout 标志）再销毁连接，避免被后续的 socket 错误覆盖
            const err = new Error('Request timeout');
            err.code = 'ETIMEDOUT';
            err.timeout = true;
            reject(err);
            req.destroy();
            return;
          }
          req.destroy();
          resolve({ ok: false, timeout: true, error: new Error('Timeout'), status: 0 });
        });
      }

      req.on('error', (err) => reject(err));

      if (postState.isPost && postState.bodyStream) {
        if (typeof postState.bodyStream.pipe === 'function') {
          postState.bodyStream.pipe(req);
        } else {
          req.write(postState.bodyStream);
          req.end();
        }
      } else {
        req.end();
      }
    });
  }

  _coreDownload(opts, postState) {
    const lib = (opts.protocol === 'https:') ? https : http;
    const dir = opts.dir || './';

    return new Promise((resolve, reject) => {
      let settled = false;
      let fileStream = null;
      let targetPath = '';

      // 失败收尾：先把已收到的数据落盘并关闭文件，再按 cleanPartial 决定是否删除半截文件
      //  - 超时：resolve { ok: false, timeout: true, ... }，与普通请求一致
      //  - 其他中断（连接断开、写文件失败等）：reject
      const abort = (err, isTimeout) => {
        if (settled) return;
        settled = true;
        req.destroy();
        const finish = (removed) => {
          if (!isTimeout) return reject(err);
          const result = { ok: false, timeout: true, error: err, status: 0 };
          if (targetPath && !removed) result.path = targetPath;
          resolve(result);
        };
        const cleanup = () => {
          if (opts.cleanPartial && targetPath) fs.unlink(targetPath, () => finish(true));
          else finish(false);
        };
        if (!fileStream || fileStream.closed) return cleanup();
        fileStream.once('close', cleanup);
        fileStream.end();
      };

      const req = lib.request(opts, (res) => {
        if (res.statusCode >= 300) {
          settled = true;
          res.resume(); // 丢弃响应体，让连接回到连接池
          // 会被跟随的重定向交给 request() 处理；其余 3xx / 4xx / 5xx 都按失败处理，不能把它们的内容存成文件
          if ((opts.redirect === 'follow' || opts.redirect === 'error') && isRedirectStatus(res.statusCode)) {
            resolve({ status: res.statusCode, headers: res.headers, redirect: true });
          } else {
            reject(new Error(`Download failed: ${res.statusCode}`));
          }
          return;
        }

        const filename = downloadFilename(res.headers['content-disposition']);

        // 创建目录和文件是同步调用，失败要走和写文件失败相同的收尾，不能变成未捕获异常
        let fd;
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          ({ fd, path: targetPath } = createUniqueFile(dir, filename));
        } catch (err) {
          res.on('error', () => {});
          abort(err, false);
          return;
        }

        fileStream = fs.createWriteStream(targetPath, { fd });
        
        // 进度条逻辑
        if (opts.progress) {
            const total = parseInt(res.headers['content-length'] || 0);
            let cur = 0;
            let lastLog = 0;
            res.on('data', c => {
                cur += c.length;
                if (total > 0 && Date.now() - lastLog > 500) {
                    process.stdout.write(`Downloading: ${((cur/total)*100).toFixed(1)}%\r`);
                    lastLog = Date.now();
                }
            });
        }

        res.pipe(fileStream);

        // 服务端中途断开：响应流报错或提前关闭（未完整接收）
        res.on('error', (err) => abort(err, false));
        res.on('close', () => { if (!res.complete) abort(new Error('Download interrupted: connection closed'), false); });

        fileStream.on('finish', () => {
            if (settled) return;
            settled = true;
            if (opts.progress) console.log('\nDone.');
            resolve(true);
        });
        fileStream.on('error', (err) => abort(err, false));
      });

      // 超时（0 表示不限制）：与普通请求相同，指这么长时间没有收到数据
      if (opts.timeout) {
        req.setTimeout(opts.timeout, () => {
          const err = new Error('Timeout');
          err.code = 'ETIMEDOUT';
          err.timeout = true;
          abort(err, true);
        });
      }

      req.on('error', (err) => abort(err, false));
      if (postState.isPost && postState.bodyStream) {
        typeof postState.bodyStream.pipe === 'function' ? postState.bodyStream.pipe(req) : req.end(postState.bodyStream);
      } else {
        req.end();
      }
    });
  }

  // --- 便捷方法 ---
  checkMethod(method, options) {
    if (typeof options !== 'object') return { method };
    options.method = method;
    return options;
  }
  async get(url, options = {}) { return this.request(url, this.checkMethod('GET', options)); }
  async post(url, options = {}) { return this.request(url, this.checkMethod('POST', options)); }
  async put(url, options = {}) { return this.request(url, this.checkMethod('PUT', options)); }
  async patch(url, options = {}) { return this.request(url, this.checkMethod('PATCH', options)); }
  async delete(url, options = {}) { return this.request(url, this.checkMethod('DELETE', options)); }
  async options(url, options = {}) { return this.request(url, this.checkMethod('OPTIONS', options)); }

  async upload(url, options = {}) {
    options = options || {};
    options.method = 'POST';
    if (!options.body && (options.files || options.form)) {
      options.body = { files: options.files, form: options.form };
      delete options.files; delete options.form;
    }
    options.headers = options.headers || {};
    options.headers['content-type'] = 'multipart/form-data';
    return this.request(url, options);
  }

  async up(url, opts = {}) {
    if (!opts.file) throw new Error('file required');
    return this.upload(url, { ...opts, files: { [opts.name || 'file']: opts.file } });
  }

  async download(url, options = {}) {
    options = options || {};
    options.method = 'GET';
    options.isDownload = true;
    return this.request(url, options);
  }

  transmit(url, opts = {}) {
    const uobj = (typeof url === 'string') ? this.parseUrl(url) : { ...url };
    if (opts.headers) uobj.headers = { ...uobj.headers, ...opts.headers };
    uobj.timeout = opts.timeout == null ? 35000 : opts.timeout;
    uobj.method = opts.method || 'GET';
    return this._coreRequest(uobj, { isPost: !!opts.rawbody, bodyStream: opts.rawbody || null });
  }

  connect(url, options = null) { return new HiiCompat(url, options || {}, this); }
}

// --------------------------------------------------------------------------
// 3. 兼容层
// --------------------------------------------------------------------------
class HiiCompat {
  constructor(url, options, goInstance) {
    this.req = goInstance;
    this.url = url;
    this.options = options;
    this.urlobj = this.req.parseUrl(url);
    this.host = this.urlobj.hostname;
    this.port = this.urlobj.port;
    this.headers = options.headers ? { ...options.headers } : null;
    // 使用新的工具函数
    this.__prefix__ = formatPrefix(this.urlobj.pathname);
  }

  get prefix() { return this.__prefix__; }
  set prefix(path) { this.__prefix__ = formatPrefix(path); }

  setHeader(key, val) {
    if (!this.headers) this.headers = {};
    if (typeof key === 'object') Object.assign(this.headers, key);
    else this.headers[key] = val;
    return this;
  }

  _makeOpts(opts, method) {
    const finalOpts = { ...this.options, ...opts };
    finalOpts.headers = { ...this.headers, ...finalOpts.headers };
    finalOpts.method = method;
    
    let reqPath = finalOpts.path || '';
    if (this.__prefix__ && !finalOpts.withoutPrefix) {
       if (!reqPath.startsWith(this.__prefix__)) {
         // 简单的路径拼接，避免重复斜杠
         reqPath = (this.__prefix__ + '/' + reqPath).replace('//', '/');
       }
    }
    if (finalOpts.query) {
       const qs = new URLSearchParams(finalOpts.query).toString();
       reqPath += (reqPath.includes('?') ? '&' : '?') + qs;
    }
    
    finalOpts.hostname = this.urlobj.hostname;
    finalOpts.port = this.urlobj.port;
    finalOpts.protocol = this.urlobj.protocol;
    finalOpts.path = reqPath;
    return finalOpts;
  }
  
  upload(opts) { return this.req.upload(this._makeOpts(opts, 'POST')); }
  up(opts) { return this.req.up(this._makeOpts(opts, 'POST')); }
  download(opts) { 
    const o = this._makeOpts(opts, 'GET');
    o.isDownload = true;
    return this.req.request(o); 
  }
}

;['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].forEach(method => {
  HiiCompat.prototype[method.toLowerCase()] = function(opts = {}) {
    return this.req.request(this._makeOpts(opts, method));
  };
});

module.exports = GoHttp;
