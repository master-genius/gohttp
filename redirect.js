'use strict';

const { fixRawUtf8 } = require('./dlname.js');

// 一个请求最多跟随 3 次重定向，第 4 次仍是重定向就报错：不会循环，也不会无休止
const MAX_REDIRECTS = 3;

const MODES = new Set(['follow', 'manual', 'error']);

// 只有这 5 个状态码是"重定向"；300、304、305、306 不是
function isRedirectStatus(s) {
  return s === 301 || s === 302 || s === 303 || s === 307 || s === 308;
}

// redirect 选项：未设置为 follow（与 fetch 一致），写错立即报错，不静默当成 follow
function checkMode(v) {
  if (v === undefined || v === null) return 'follow';
  if (!MODES.has(v)) throw new Error(`Invalid redirect option: ${String(v)} (expected 'follow', 'manual' or 'error')`);
  return v;
}

function redirectError(code, message, status) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

// 跳转后的方法（fetch 规范）：301/302 只把 POST 改成 GET；303 把 GET / HEAD 以外的都改成 GET；
// 307 / 308 以及其余情况保持原方法
function nextMethod(status, method) {
  if (status === 303) return (method === 'GET' || method === 'HEAD') ? method : 'GET';
  if ((status === 301 || status === 302) && method === 'POST') return 'GET';
  return method;
}

const BODY_HEADERS = new Set(['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location', 'transfer-encoding']);
const CROSS_ORIGIN_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'host']);

// 生成下一跳的请求头：不再带 body 时去掉描述 body 的头；跨源时去掉凭据和 host，
// 避免把 token / cookie 发给另一个站点，或者让手写的 host 把请求指向旧主机
function cleanHeaders(headers, dropBody, crossOrigin) {
  const out = {};
  for (const k in headers) {
    const lk = k.toLowerCase();
    if (dropBody && BODY_HEADERS.has(lk)) continue;
    if (crossOrigin && CROSS_ORIGIN_HEADERS.has(lk)) continue;
    out[k] = headers[k];
  }
  return out;
}

// 以 base 为基准解析 Location（相对、绝对都行）；缺失、非法、不是 http(s) 都返回 null，由调用方原样返回这个 3xx。
// Node 把头按 latin1 解码，服务端直接放的 UTF-8 字节（Location: /文件）要先还原，否则会被当成两个字符再编码一次
function resolveLocation(base, location) {
  if (typeof location !== 'string' || location === '') return null;
  try {
    const u = new URL(fixRawUtf8(location), base);
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u : null;
  } catch (e) {
    return null;
  }
}

module.exports = { MAX_REDIRECTS, isRedirectStatus, checkMode, redirectError, nextMethod, cleanHeaders, resolveLocation };
