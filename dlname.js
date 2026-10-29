'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SEMICOLON = 59;
const EQUALS = 61;
const QUOTE = 34;
const BACKSLASH = 92;

const STAR = 42;

// 从 pos 起的 8 个字符是否为 filename（不区分大小写）。按字符码比较，不产生临时字符串；
// 只有字母才会在 |32 之后落进 a-z，所以不会误判其它字符
function isFilename(s, pos) {
  return (s.charCodeAt(pos) | 32) === 102 && (s.charCodeAt(pos + 1) | 32) === 105 &&
    (s.charCodeAt(pos + 2) | 32) === 108 && (s.charCodeAt(pos + 3) | 32) === 101 &&
    (s.charCodeAt(pos + 4) | 32) === 110 && (s.charCodeAt(pos + 5) | 32) === 97 &&
    (s.charCodeAt(pos + 6) | 32) === 109 && (s.charCodeAt(pos + 7) | 32) === 101;
}

// RFC 8187 的扩展值：charset'lang'pct-encoded。只支持规范要求必须实现的 UTF-8 和 ISO-8859-1，
// 其它字符集、格式不对、解出来为空都返回 ''，由调用方回退到普通 filename
function decodeExtValue(v) {
  const p1 = v.indexOf("'");
  if (p1 === -1) return '';
  const p2 = v.indexOf("'", p1 + 1);
  if (p2 === -1) return '';
  // 绝大多数是 UTF-8，直接按字符码判断，不为字符集名建临时字符串
  if (p1 === 5 && (v.charCodeAt(0) | 32) === 117 && (v.charCodeAt(1) | 32) === 116 && (v.charCodeAt(2) | 32) === 102 &&
      v.charCodeAt(3) === 45 && v.charCodeAt(4) === 56) {
    const enc = v.slice(p2 + 1);
    try {
      return decodeURIComponent(enc);
    } catch (e) {
      return enc; // 百分号编码不合法时按原文处理，不能让响应回调抛异常
    }
  }
  if (v.slice(0, p1).toLowerCase() === 'iso-8859-1') {
    return v.slice(p2 + 1).replace(/%([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return '';
}

// buffer.isUtf8 不抛异常、原生校验（Node 18.14 / 19.4 起有）；没有时回退到严格解码器，ignoreBOM 让两条路径对 BOM 的处理一致
const { isUtf8 } = require('node:buffer');
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Node 把响应头按 latin1 解码，服务端在 filename="..." 里直接放的 UTF-8 字节会变成 "æ¥å" 这样的乱码。
// 值里全是 latin1 范围的字符且含高位字节时，把它们当作 UTF-8 严格解码；
// 不是合法 UTF-8（例如真正的 latin1 文件名 café）就保持原样。超出 latin1 范围的字符说明已经是 Unicode，也不动
function fixRawUtf8(s) {
  let high = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 255) return s;
    if (c > 127) high = true;
  }
  if (!high) return s; // 纯 ASCII：一遍扫完直接返回
  const buf = Buffer.from(s, 'latin1');
  if (isUtf8) return isUtf8(buf) ? buf.toString('utf8') : s;
  try {
    return UTF8.decode(buf);
  } catch (e) {
    return s;
  }
}

// 按 RFC 6266 逐个读取 Content-Disposition 的参数，取出文件名（未做任何安全处理）：
//   - 单遍扫描，不用正则回溯，耗时与头长度成线性关系
//   - 参数名整词匹配（不会把 xfilename 或别的参数值里的 filename= 当成文件名）
//   - 引号里可以有 ';'，\" 和 \\ 按转义处理（其它反斜杠原样保留，兼容 C:\dir\a.txt 这种写法）
//   - filename* 优先于 filename，与出现顺序无关；filename* 不可用时回退到 filename
//   - 同名参数以第一个为准
function parseFilename(cd) {
  const n = cd.length;
  let plain = '';
  let seenPlain = false;
  let i = 0;

  while (i < n) {
    // 参数名：到 '=' 或 ';' 为止；没有 '=' 的是 disposition-type 或无值参数，跳过
    let j = i;
    let c = 0;
    while (j < n && (c = cd.charCodeAt(j)) !== EQUALS && c !== SEMICOLON) j++;
    if (j >= n) break;
    if (c === SEMICOLON) { i = j + 1; continue; }

    let ns = i;
    while (ns < j && cd.charCodeAt(ns) <= 32) ns++;
    let ne = j;
    while (ne > ns && cd.charCodeAt(ne - 1) <= 32) ne--;
    const len = ne - ns;

    // 参数值：带引号读到配对的引号，否则读到 ';'
    let k = j + 1;
    while (k < n && cd.charCodeAt(k) <= 32) k++;
    let value;
    let next;
    if (k < n && cd.charCodeAt(k) === QUOTE) {
      let e = k + 1;
      let escaped = false;
      while (e < n) {
        const ch = cd.charCodeAt(e);
        if (ch === BACKSLASH) { escaped = true; e += 2; continue; }
        if (ch === QUOTE) break;
        e++;
      }
      value = cd.slice(k + 1, e < n ? e : n);
      if (escaped) value = value.replace(/\\(["\\])/g, '$1');
      const sc = cd.indexOf(';', e + 1);
      next = sc === -1 ? n : sc + 1;
    } else {
      const sc = cd.indexOf(';', k);
      const end = sc === -1 ? n : sc;
      value = cd.slice(k, end).trimEnd();
      next = end + 1;
    }
    i = next;

    if (len === 9) {
      if (cd.charCodeAt(ns + 8) === STAR && isFilename(cd, ns)) {
        const name = decodeExtValue(value);
        if (name) return name;
      }
    } else if (len === 8 && !seenPlain && isFilename(cd, ns)) {
      plain = value;
      seenPlain = true;
    }
  }
  return fixRawUtf8(plain);
}

// 从 Content-Disposition 取下载文件名（H1 / H2 共用）。
// 服务端给的名字不可信：只保留最后一段，去掉目录部分和控制字符，
// 避免 "../x"、"a/b"、"..\\x" 之类的值让文件写到 dir 之外。
// 取不到可用的名字（缺失、为空、只剩 . 或 ..）时返回 md5 随机名。
function downloadFilename(contentDisposition) {
  let name = typeof contentDisposition === 'string' ? parseFilename(contentDisposition) : '';

  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\x00-\x1f\x7f]/g, '');
  const segments = name.split(/[\\/]/).filter(Boolean);
  name = segments.length ? segments[segments.length - 1] : '';
  if (name === '.' || name === '..') name = '';

  return name || crypto.createHash('md5').update(Date.now().toString()).digest('hex');
}

const MAX_CREATE_ATTEMPTS = 1000;

// 在 dir 里新建下载文件，返回已打开的 { fd, path }。
// 用 'wx'（O_EXCL）创建：判断是否已存在和创建是同一个原子操作，所以并发下载同名文件（含多进程）
// 不会互相覆盖，也不会顺着已有的（包括悬空的）符号链接写到别处。
// 重名时先试 <时间戳>-<名字>，仍冲突再加一段随机串，避免同一毫秒内大量冲突时逐个试探。
function createUniqueFile(dir, filename) {
  let target = path.join(dir, filename);
  for (let i = 1; ; i++) {
    try {
      return { fd: fs.openSync(target, 'wx'), path: target };
    } catch (e) {
      if (e.code !== 'EEXIST' || i >= MAX_CREATE_ATTEMPTS) throw e;
    }
    const stamp = Date.now();
    target = path.join(dir, i === 1
      ? `${stamp}-${filename}`
      : `${stamp}-${Math.random().toString(36).slice(2, 8)}-${filename}`);
  }
}

module.exports = { downloadFilename, parseFilename, createUniqueFile, fixRawUtf8 };
