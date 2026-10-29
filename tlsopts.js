'use strict';

const fs = require('fs');

// 证书类选项（cert / key / ca / pfx）统一加载：
// Buffer 原样使用；字符串含 PEM 头则当作 PEM 文本，否则当作文件路径读取；数组逐项处理
function loadPem(value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  if (Array.isArray(value)) return value.map((v) => loadPem(v, name));
  if (typeof value === 'string' && !value.includes('-----BEGIN')) {
    if (!fs.existsSync(value)) throw new Error(`${name} 文件不存在: ${value}`);
    return fs.readFileSync(value);
  }
  return value;
}

// 从选项对象中取出 TLS 证书相关字段（已加载），未设置的字段不出现在结果里
function pickTlsOptions(options) {
  const out = {};
  for (const k of ['cert', 'key', 'ca', 'pfx']) {
    const v = loadPem(options[k], k);
    if (v !== undefined) out[k] = v;
  }
  if (options.passphrase !== undefined) out.passphrase = options.passphrase;
  return out;
}

module.exports = { loadPem, pickTlsOptions };
