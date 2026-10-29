'use strict';

const http2 = require('node:http2');
const fs = require('node:fs');
const path = require('node:path');
const { URL, URLSearchParams } = require('node:url');
const { PassThrough } = require('node:stream');
const BodyMaker = require('./bodymaker.js');
const { pickTlsOptions } = require('./tlsopts.js');
const { downloadFilename, createUniqueFile } = require('./dlname.js');
const { MAX_REDIRECTS, isRedirectStatus, checkMode, redirectError, nextMethod, cleanHeaders, resolveLocation } = require('./redirect.js');

// --------------------------------------------------------------------------
// 工具函数
// --------------------------------------------------------------------------
function formatPrefix(p) {
  if (typeof p !== 'string') return '';
  p = p.replace(/\/+$/, '');
  if (p.length === 0) return '';
  if (p[0] !== '/') p = '/' + p;
  return p;
}

// --------------------------------------------------------------------------
// HTTP/2 Client 类 (单 Session 管理)
// --------------------------------------------------------------------------
class GoHttp2 {
  constructor(urlStr, options = {}) {
    this.urlStr = urlStr;
    this.options = {
      verifyCert: true,
      rejectUnauthorized: true, // 默认安全，verifyCert: true 时改为 false
      timeout: 35000,
      keepalive: true,
      reconnDelay: 1000,
      connectTimeout: 5000, // 请求等待连接恢复的上限（毫秒），0 表示不限制
      debug: false,
      ...options
    };

    if (this.options.timeout == null) this.options.timeout = 35000;
    if (this.options.connectTimeout == null) this.options.connectTimeout = 5000;

    if (!this.options.verifyCert) {
      this.options.rejectUnauthorized = false;
    }

    this.maxBody = 200 * 1024 * 1024;
    if (options.maxBody && typeof options.maxBody === 'number') {
      this.maxBody = options.maxBody;
    }

    this.bodymaker = new BodyMaker(options);

    // 证书类选项在构造时就加载，路径写错会立刻抛出而不是在重连循环里静默失败
    this._tls = pickTlsOptions(this.options);
    this._connectError = null; // 最近一次会话级错误（如 TLS 校验失败），供请求失败时给出真实原因

    // 内部状态
    this.session = null;
    this.connecting = false;
    this.closed = false; // 用户主动关闭
    this._reconnectTimer = null;
    
    // 解析 URL
    try {
      this.urlobj = new URL(urlStr);
    } catch (e) {
      throw new Error(`Invalid URL: ${urlStr}`);
    }

    // 初始化前缀 (兼容旧逻辑)
    this.prefix = this.urlobj.pathname !== '/' ? formatPrefix(this.urlobj.pathname) : '';

    // 立即连接
    this._connect();
  }

  // ----------------------------------------------------------------------
  // 连接管理 (核心逻辑)
  // ----------------------------------------------------------------------
  _connect() {
    if (this.session && !this.session.destroyed) return;
    if (this.closed) return;

    this.connecting = true;

    const extra = this.options.connect || {};
    const connectOpts = {
      rejectUnauthorized: this.options.rejectUnauthorized,
      // 启用对端最大并发流设置
      peerMaxConcurrentStreams: 100,
      ...this._tls,
      ...extra,
      // settings 与默认值浅合并，用户只改一项时不丢掉默认窗口大小
      settings: {
        enablePush: false,
        initialWindowSize: 6291456, // 6MB 窗口，提升大文件传输速度
        ...extra.settings,
      }
    };

    if (this.options.checkServerIdentity) {
        connectOpts.checkServerIdentity = this.options.checkServerIdentity;
    }

    try {
      if (this.options.debug) console.log(`[H2] Connecting to ${this.urlobj.origin}...`);
      
      this.session = http2.connect(this.urlobj.origin, connectOpts);

      this.session.on('connect', () => {
        this.connecting = false;
        this._connectError = null;
        if (this.options.debug) console.log('[H2] Connected.');
      });

      this.session.on('error', (err) => {
        this._connectError = err;
        if (this.options.debug) console.error('[H2] Session Error:', err.message);
        // Error 会触发 close，逻辑在 close 中处理
      });

      const session = this.session;
      session.on('close', () => {
        session._closedEmitted = true;
        // 旧会话的 close 可能在新会话建立之后才到达，不能清掉新会话
        if (this.session !== session) return;
        this.session = null;
        this.connecting = false;
        if (!this.closed && this.options.keepalive) {
          this._scheduleReconnect();
        }
      });
      
      this.session.on('goaway', () => {
         // 服务器通知即将关闭，不再发送新请求，但在 keepalive 模式下我们会尝试重建 session
         if (this.options.debug) console.warn('[H2] Session GOAWAY');
      });

    } catch (err) {
      this.connecting = false;
      if (this.options.debug) console.error('[H2] Connect Throw:', err);
      this._scheduleReconnect();
    }
  }

  // 会话建立阶段失败（如 TLS 校验未通过）时，流上先收到 ERR_HTTP2_STREAM_CANCEL，
  // 会话上的真实错误稍后才触发；此时等会话关闭后改用真实错误 reject
  _rejectStream(err, reject, session) {
    if (err && err.code === 'ERR_HTTP2_STREAM_CANCEL' && session && session.connecting) {
      if (session._closedEmitted) return reject(this._connectError || err); // close 已触发，不会再有后续事件
      // 同一个会话上可能有大量并发请求同时失败，共用一个 close 监听器，避免监听器堆积
      if (!session._failWaiters) {
        const waiters = session._failWaiters = [];
        session.once('close', () => {
          for (const fail of waiters) fail(this._connectError);
        });
      }
      session._failWaiters.push((real) => reject(real || err));
      return;
    }
    reject(err);
  }

  _scheduleReconnect() {
    if (this.closed || this._reconnectTimer) return;
    if (this.options.debug) console.log(`[H2] Reconnecting in ${this.options.reconnDelay}ms...`);
    
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connect();
    }, this.options.reconnDelay);
  }

  /**
   * 等待连接可用
   */
  async _waitForConnection() {
    if (this.session && !this.session.destroyed && !this.session.closed) {
      return this.session;
    }
    
    if (this.closed) throw new Error('Client is closed');

    // 如果断开了，尝试触发连接
    if (!this.connecting) this._connect();

    // 轮询等待 (比 EventEmitter 更简单且不易内存泄漏)，直到连接可用或超过 connectTimeout
    const limit = this.options.connectTimeout > 0 ? this.options.connectTimeout : 0; // 非正数、NaN 都按 0（不限制）处理
    const deadline = limit > 0 ? Date.now() + limit : Infinity;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 100));
      if (this.closed) throw new Error('Client is closed');
      if (this.session && !this.session.destroyed && !this.session.closed) {
        return this.session;
      }
      // 不限时等待时，不会自动重连的客户端连不上就直接失败，避免永远挂起
      if (limit === 0 && !this.options.keepalive && !this.connecting && !this._reconnectTimer) break;
    }
    throw this._connectError || new Error('Connection timeout or failed');
  }

  // ----------------------------------------------------------------------
  // 请求核心
  // ----------------------------------------------------------------------
  async request(reqobj) {
    // redirect：follow（默认）/ manual / error，写错在发请求之前就报错
    reqobj.redirect = checkMode(reqobj.redirect);
    const ctx = { bodyStream: null };
    const res = await this._requestOnce(reqobj, ctx);

    // 绝大多数请求走这里：不是重定向（或 manual）就直接返回
    if (reqobj.redirect === 'manual' || !res || !isRedirectStatus(res.status)) return this._finish(res, reqobj, false);
    return this._followRedirects(res, reqobj, ctx);
  }

  // 当前请求的完整地址（实际发出的 path，含前缀和查询串）
  _urlOf(reqobj) {
    const p = reqobj.path || '/';
    return this.urlobj.origin + (p[0] === '/' ? p : '/' + p);
  }

  _finish(res, reqobj, redirected) {
    if (res !== null && typeof res === 'object') {
      res.url = this._urlOf(reqobj);
      res.redirected = redirected;
    }
    return res;
  }

  // 自动跟随重定向，最多 MAX_REDIRECTS 次，第 4 次仍是重定向就报错。
  // 一个 GoHttp2 绑定一个 origin：只能跟随同源的跳转；跨源、没有可用 Location 的 3xx 原样返回，
  // 调用方可以从 headers.location 自行处理；下载则按失败处理
  async _followRedirects(res, reqobj, ctx) {
    const isDownload = !!reqobj.isDownload;
    let hops = 0;
    for (;;) {
      if (reqobj.redirect === 'error') {
        throw redirectError('ERR_REDIRECT', `Redirect not allowed: ${res.status}`, res.status);
      }
      let target = null;
      try { target = resolveLocation(new URL(this._urlOf(reqobj)), res.headers.location); } catch (e) { /* 地址无法解析，按无法跟随处理 */ }
      if (!target || target.origin !== this.urlobj.origin) {
        if (isDownload) throw new Error(`Download failed with status: ${res.status}`);
        return this._finish(res, reqobj, hops > 0);
      }
      if (hops >= MAX_REDIRECTS) {
        throw redirectError('ERR_TOO_MANY_REDIRECTS', `Too many redirects (max ${MAX_REDIRECTS})`, res.status);
      }
      hops++;
      const method = nextMethod(res.status, reqobj.method);
      const dropBody = method !== reqobj.method;
      // 下一跳用一个全新的参数对象：路径已经是完整的，不能再加前缀、再追加 query；
      // files / form 已经转成 body，保留会让 _normalizeOptions 又把方法改回 POST
      const next = { ...reqobj, method, headers: cleanHeaders(reqobj.headers, dropBody, false), path: target.pathname + target.search, withoutPrefix: true };
      delete next.query; delete next.files; delete next.form;
      if (dropBody) { delete next.body; delete next.rawBody; delete next.multipart; }
      // 上一跳放弃的上传流不再使用，关掉它，避免文件句柄一直占着；下一跳会按 body 重新生成
      if (ctx.bodyStream && typeof ctx.bodyStream.destroy === 'function') ctx.bodyStream.destroy();
      reqobj = next;
      ctx = { bodyStream: null, boundary: ctx.boundary };
      res = await this._requestOnce(reqobj, ctx);
      if (!res || !isRedirectStatus(res.status)) return this._finish(res, reqobj, true);
    }
  }

  async _requestOnce(reqobj, ctx) {
    // 1. 预处理参数
    reqobj = this._normalizeOptions(reqobj);
    
    // 2. 准备 Headers
    const headers = {
      ':method': reqobj.method,
      ':path': reqobj.path,
      ...reqobj.headers
    };

    // 3. 处理 Body (流式)
    let bodyStream = null;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(reqobj.method) && (reqobj.body || reqobj.rawBody)) {
      // Logic mirrors gohttp.js optimization
      let contentType = headers['content-type'] || '';

      // 优先处理 rawBody，如果提供了 rawBody 则直接使用它
      if (reqobj.rawBody) {
         let buf = Buffer.isBuffer(reqobj.rawBody) ? reqobj.rawBody : Buffer.from(reqobj.rawBody);
         // HTTP/2 推荐尽量带 content-length
         if (!contentType.includes('multipart')) {
            headers['content-length'] = buf.length;
         }
         bodyStream = buf;
      }
      // Multipart
      else if (contentType.includes('multipart/form-data') || reqobj.multipart) {
        // 重定向后重发时沿用同一个 boundary，保证两次发出的字节完全一致
        const boundary = ctx.boundary || this.bodymaker.generateBoundary();
        ctx.boundary = boundary;
        const len = await this.bodymaker.calculateLength(reqobj.body, boundary);
        headers['content-type'] = `multipart/form-data; boundary=${boundary}`;
        headers['content-length'] = len;
        bodyStream = this.bodymaker.makeUploadStream(reqobj.body, boundary);
      }
      // UrlEncoded
      else if (contentType === 'application/x-www-form-urlencoded') {
        const payload = new URLSearchParams(reqobj.body).toString();
        const buf = Buffer.from(payload);
        headers['content-length'] = buf.length;
        bodyStream = buf;
      }
      // JSON / Raw
      else {
         let buf;
         if (Buffer.isBuffer(reqobj.body)) {
             buf = reqobj.body;
         } else if (typeof reqobj.body === 'object') {
             if (!contentType) headers['content-type'] = 'application/json';
             buf = Buffer.from(JSON.stringify(reqobj.body));
         } else {
             buf = Buffer.from(String(reqobj.body));
         }
         // HTTP/2 推荐尽量带 content-length
         if (!contentType.includes('multipart')) {
            headers['content-length'] = buf.length;
         }
         bodyStream = buf;
      }
    }

    ctx.bodyStream = bodyStream;

    // 4. 获取 Session 并发送
    const session = await this._waitForConnection();
    
    // 发起请求 (options 可以包含 endStream: false 等)
    const reqOptions = { ...reqobj.options };
    if (bodyStream && reqOptions.endStream === undefined) reqOptions.endStream = false;
    const req = session.request(headers, reqOptions);

    // 普通请求超时的处理由下面的 Promise 注册，结果与 HTTP/1.1 一致
    const hooks = { onTimeout: null };

    // 设置超时（0 表示不超时）
    if (reqobj.timeout) {
      req.setTimeout(reqobj.timeout, () => {
        if (reqobj.sseCallback) {
          // 流式请求超时按异常处理：以带 code 和 timeout 标志的错误销毁流，
          // 否则 close 会触发 end，被误当成正常结束（回调收到 null、返回 ok:true）
          const err = new Error('Request timeout');
          err.code = 'ETIMEDOUT';
          err.timeout = true;
          req.destroy(err);
          return;
        }
        if (hooks.onTimeout) hooks.onTimeout();
        req.close(http2.constants.NGHTTP2_CANCEL);
      });
    }

    // 5. 如果有下载需求，转交给 download 处理器
    if (reqobj.isDownload) {
      return this._handleDownload(req, reqobj, bodyStream, hooks);
    }

    // 6. 普通请求处理
    return new Promise((resolve, reject) => {
      if (!reqobj.sseCallback) {
        hooks.onTimeout = () => resolve({ ok: false, timeout: true, error: new Error('Timeout'), status: 0 });
      }

      const response = {
        headers: {},
        status: 0,
        ok: false,
        url: '',
        redirected: false,
        data: null, // Buffer
        text: (encoding = reqobj.encoding || 'utf8') => (response.data ? response.data.toString(encoding) : ''),
        json: (encoding = reqobj.encoding || 'utf8') => JSON.parse(response.data.toString(encoding)),
        blob: () => {
          return response.data
        }
      };

      // 根据是否有sseCallback和是否为SSE响应决定处理方式
      if (reqobj.sseCallback) {
        req.on('response', (headers, flags) => {
          response.headers = headers;
          response.status = headers[':status'];
          response.ok = response.status >= 200 && response.status < 300;

          // 检查是否为SSE响应
          const contentType = headers['content-type'] || '';
          const isSSEType = (contentType.includes('text/event-stream') ||
                           (contentType.includes('text/plain') && reqobj.sse && response.ok)) &&
                           !((reqobj.redirect === 'follow' || reqobj.redirect === 'error') && isRedirectStatus(response.status));

          if (isSSEType) {
            // 使用SSE回调处理
            let sse_options = { headers, status: response.status };

            // 与 gohttp.js 一致：指定 encoding 时由流式解码器处理，回调收到完整字符的字符串
            if (reqobj.encoding) req.setEncoding(reqobj.encoding);

            req.on('data', (chunk) => {
              reqobj.sseCallback(chunk, sse_options);
            });

            req.on('end', () => {
              reqobj.sseCallback(null, sse_options); // 通知结束
              resolve({
                status: response.status,
                headers: response.headers,
                ok: response.ok,
                data: null,
                text: () => '', // SSE模式下不返回文本内容
                json: () => {}, // SSE模式下不返回JSON
                blob: () => Buffer.alloc(0) // SSE模式下不返回blob
              });
            });
          } else {
            // 非SSE响应，继续使用传统处理方式
            const chunks = [];
            let totalLen = 0;

            req.on('data', (chunk) => {
              chunks.push(chunk);
              totalLen += chunk.length;
              // 简单防护
              if (totalLen > this.maxBody) {
                  req.close();
                  reject(new Error('Response too large'));
              }
            });

            req.on('end', () => {
              response.data = Buffer.concat(chunks, totalLen);
              resolve(response);
            });
          }
        });
      } else {
        // 无SSE回调，使用传统处理方式
        const chunks = [];
        let totalLen = 0;

        req.on('response', (headers, flags) => {
          response.headers = headers;
          response.status = headers[':status'];
          response.ok = response.status >= 200 && response.status < 300;
        });

        req.on('data', (chunk) => {
          chunks.push(chunk);
          totalLen += chunk.length;
          // 简单防护
          if (totalLen > this.maxBody) {
              req.close();
              reject(new Error('Response too large'));
          }
        });

        req.on('end', () => {
          response.data = Buffer.concat(chunks, totalLen);
          resolve(response);
        });
      }

      req.on('error', (err) => this._rejectStream(err, reject, session));

      // 发送 Body
      if (bodyStream) {
        if (typeof bodyStream.pipe === 'function') {
            bodyStream.pipe(req);
        } else {
            req.write(bodyStream);
            req.end();
        }
      } else {
        req.end();
      }
    });
  }

  // ----------------------------------------------------------------------
  // 下载处理 (流式，去除了 Sync)
  // ----------------------------------------------------------------------
  _handleDownload(req, reqobj, bodyStream, hooks) {
    return new Promise((resolve, reject) => {
      let isResolved = false; // 防止多次 resolve/reject
      let fileStream = null;
      let targetPath = '';

      // 失败收尾：先把已收到的数据落盘并关闭文件，再按 cleanPartial 决定是否删除半截文件
      //  - 超时：resolve { ok: false, timeout: true, ... }，与普通请求一致
      //  - 其他中断（连接断开、写文件失败等）：reject
      const abort = (err, isTimeout) => {
        if (isResolved) return;
        isResolved = true;
        const finish = (removed) => {
          if (!isTimeout) return this._rejectStream(err, reject, req.session);
          const result = { ok: false, timeout: true, error: err, status: 0 };
          if (targetPath && !removed) result.path = targetPath;
          resolve(result);
        };
        const cleanup = () => {
          if (reqobj.cleanPartial && targetPath) fs.unlink(targetPath, () => finish(true));
          else finish(false);
        };
        if (!fileStream || fileStream.closed) return cleanup();
        fileStream.once('close', cleanup);
        fileStream.end();
      };

      hooks.onTimeout = () => abort(new Error('Timeout'), true);
      
      req.on('response', (headers) => {
        const status = headers[':status'];
        if (status >= 300) {
          isResolved = true;
          // 会被跟随的重定向交给 request() 处理；其余 3xx / 4xx / 5xx 都按失败处理，不能把它们的内容存成文件
          if ((reqobj.redirect === 'follow' || reqobj.redirect === 'error') && isRedirectStatus(status)) {
            resolve({ status, headers, redirect: true });
          } else {
            reject(new Error(`Download failed with status: ${status}`));
          }
          req.close();
          return;
        }

        // 文件名解析
        const filename = downloadFilename(headers['content-disposition']);

        const dir = reqobj.dir || './';

        // 创建目录和文件是同步调用，失败要走和写文件失败相同的收尾，不能变成未捕获异常；
        // 文件用 O_EXCL 创建，重名时自动改名，并发下载同名文件不会互相覆盖
        let fd;
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          ({ fd, path: targetPath } = createUniqueFile(dir, filename));
        } catch (err) {
          req.close();
          abort(err, false);
          return;
        }

        fileStream = fs.createWriteStream(targetPath, { fd });
        
        // 进度
        if (reqobj.progress) {
             const total = parseInt(headers['content-length'] || 0);
             let cur = 0;
             let lastLog = 0;
             req.on('data', c => {
                 cur += c.length;
                 if (total > 0 && Date.now() - lastLog > 800) {
                     process.stdout.write(`[H2] Downloading: ${((cur/total)*100).toFixed(1)}%\r`);
                     lastLog = Date.now();
                 }
             });
        }

        req.pipe(fileStream);

        fileStream.on('finish', () => {
             if (reqobj.progress) console.log('\n[H2] Download Done.');
             if (!isResolved) resolve({ ok: true, path: targetPath });
        });
        
        fileStream.on('error', (err) => abort(err, false));
      });

      req.on('error', (err) => abort(err, false));

      // 流在没有正常结束的情况下关闭（例如对端复位）：同样视为中断
      let ended = false;
      req.on('end', () => { ended = true; });
      req.on('close', () => {
        if (!ended) abort(new Error('Download interrupted: stream closed'), false);
      });

      // 发送 Body (如下载接口需要 POST 参数)
      if (bodyStream) {
        if (typeof bodyStream.pipe === 'function') bodyStream.pipe(req);
        else { req.write(bodyStream); req.end(); }
      } else {
        req.end();
      }
    });
  }

  // ----------------------------------------------------------------------
  // 参数归一化
  // ----------------------------------------------------------------------
  _normalizeOptions(reqobj) {
    // 兼容 { method: 'GET' } 或直接传 path 字符串的情况 (如果调用层封装过)
    if (!reqobj.headers) reqobj.headers = {};
    
    if (!reqobj.method) reqobj.method = 'GET';
    reqobj.method = reqobj.method.toUpperCase();

    // 路径处理
    let reqPath = reqobj.path || reqobj.pathname || '/';
    
    // 前缀处理 (H2 中 :path 必须是完整路径)
    if (this.prefix && !reqobj.withoutPrefix) {
      if (!reqPath.startsWith(this.prefix)) {
        reqPath = path.posix.join(this.prefix, reqPath);
      }
    }

    // Query 处理
    if (reqobj.query) {
      const q = new URLSearchParams(reqobj.query).toString();
      reqPath += (reqPath.includes('?') ? '&' : '?') + q;
    }

    reqobj.path = reqPath;

    // timeout 为 0 表示不超时，只有未设置时才取实例默认值
    if (reqobj.timeout == null) reqobj.timeout = this.options.timeout;
    
    // 自动兼容 upload 语法糖
    if (reqobj.files || reqobj.form) {
        if (!reqobj.body) reqobj.body = { files: reqobj.files, form: reqobj.form };
        reqobj.multipart = true;
        reqobj.method = 'POST'; // 强制 POST
    }

    return reqobj;
  }

  // ----------------------------------------------------------------------
  // 公共 API (语法糖)
  // ----------------------------------------------------------------------
  async get(reqobj) { reqobj.method = 'GET'; return this.request(reqobj); }
  async post(reqobj) { reqobj.method = 'POST'; return this.request(reqobj); }
  async put(reqobj) { reqobj.method = 'PUT'; return this.request(reqobj); }
  async patch(reqobj) { reqobj.method = 'PATCH'; return this.request(reqobj); }
  async delete(reqobj) { reqobj.method = 'DELETE'; return this.request(reqobj); }
  
  async upload(reqobj) { 
      reqobj.multipart = true; 
      if(!reqobj.method) reqobj.method = 'POST';
      return this.request(reqobj);
  }

  async up(reqobj) {
    if (!reqobj.file) throw new Error('file required');
    return this.upload({ ...reqobj, files: { [reqobj.name || 'file']: reqobj.file } });
  }

  async download(reqobj) {
      reqobj.method = 'GET';
      reqobj.isDownload = true;
      return this.request(reqobj);
  }

  close() {
    this.closed = true;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    if (this.session && !this.session.destroyed) {
      this.session.close();
    }
  }
}

// --------------------------------------------------------------------------
// 为了兼容旧的 SessionPool 接口，如果真的有人需要海量连接
// --------------------------------------------------------------------------
class SessionPool {
  constructor(url, options = {}) {
    this.max = options.max || 1; // HTTP/2 通常 1 个就够了
    this.pool = [];
    this.cursor = 0;
    
    for (let i = 0; i < this.max; i++) {
      this.pool.push(new GoHttp2(url, options));
    }
  }

  _getClient() {
    // 简单的轮询负载均衡
    const client = this.pool[this.cursor];
    this.cursor = (this.cursor + 1) % this.pool.length;
    return client;
  }

  // 代理所有方法
  async request(reqobj) { return this._getClient().request(reqobj); }
  async get(reqobj) { return this._getClient().get(reqobj); }
  async post(reqobj) { return this._getClient().post(reqobj); }
  async put(reqobj) { return this._getClient().put(reqobj); }
  async upload(reqobj) { return this._getClient().upload(reqobj); }

  async up(reqobj) {return this.upload(reqobj);}

  async download(reqobj) { return this._getClient().download(reqobj); }
  
  close() { this.pool.forEach(c => c.close()); }
}

GoHttp2.SessionPool = SessionPool

module.exports = GoHttp2;
