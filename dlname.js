'use strict';

const crypto = require('node:crypto');

// 从 Content-Disposition 取下载文件名（H1 / H2 共用）。
// 服务端给的名字不可信：只保留最后一段，去掉目录部分和控制字符，
// 避免 "../x"、"a/b"、"..\\x" 之类的值让文件写到 dir 之外。
// 取不到可用的名字（缺失、为空、只剩 . 或 ..）时返回 md5 随机名。
function downloadFilename(contentDisposition) {
  let name = '';
  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*=utf-8''(.+)/i);
    if (utf8Match) {
      try {
        name = decodeURIComponent(utf8Match[1]);
      } catch (e) {
        name = utf8Match[1]; // 百分号编码不合法时按原文处理，不能让响应回调抛异常
      }
    } else {
      const standardMatch = contentDisposition.match(/filename="?([^";]+)"?/i);
      if (standardMatch) name = standardMatch[1];
    }
  }

  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\x00-\x1f\x7f]/g, '');
  const segments = name.split(/[\\/]/).filter(Boolean);
  name = segments.length ? segments[segments.length - 1] : '';
  if (name === '.' || name === '..') name = '';

  return name || crypto.createHash('md5').update(Date.now().toString()).digest('hex');
}

module.exports = { downloadFilename };
