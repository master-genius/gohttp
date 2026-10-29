'use strict';

const { StringDecoder } = require('string_decoder');

// 规范约定：没有 event 字段的事件，类型就是 message
const DEFAULT_EVENT = 'message';

const NEWLINE = /[\r\n]/;

/**
 * SSE 流式解析器（遵循 WHATWG EventSource 的解析规则）
 *
 * 每个实例独立持有解码器、行缓冲和当前事件状态，一个实例对应一条流。
 * 输入可以是任意切分的 Buffer / string：半个 UTF-8 字符、半行、半个事件都会被缓存到下一块。
 *
 * 解析出的消息对象：
 *   { event, content, id, retry, raw }
 *   event   事件类型，没有 event 字段时为 'message'
 *   content data 文本（多行 data 用 \n 连接）；json 选项开启时为 JSON.parse 的结果
 *   id      最近一次 id 字段的值（规范里的 lastEventId，跨事件保持）
 *   retry   本事件块里声明的重连间隔（毫秒），没有则为 undefined
 *   raw     本事件块的字段行原文（不含注释行）
 */
class SSEParser {
  /**
   * @param {object} [options]
   * @param {boolean} [options.json=false] 为 true 时对 content 做 JSON.parse，
   *   失败则 content 保持原字符串，事件上带 error 字段，并触发 onError 处理器
   */
  constructor(options = {}) {
    this.options = Object.assign({ json: false }, options);

    this._handlers = new Map(); // 事件名 -> [fn]
    this._any = [];
    this._errors = [];
    this._ends = [];
    this._pending = null;       // 处理器抛出且无人接管的异常，处理完本块后再抛

    this.lastEventId = '';
    this.retry = null;
    this._resetStream();
  }

  // ----------------------------------------------------------------------
  // 注册处理器（服务端事件名不受限制，生命周期用独立方法，互不占用名字）
  // ----------------------------------------------------------------------

  /** 监听指定类型的事件，name 可以是任意字符串（包括 error / end / message） */
  on(name, fn) {
    this._checkArgs(name, fn);
    const list = this._handlers.get(name);
    if (list) list.push(fn); else this._handlers.set(name, [fn]);
    return this;
  }

  /** 只触发一次的 on */
  once(name, fn) {
    this._checkArgs(name, fn);
    const wrap = (evt) => { this.off(name, wrap); fn(evt); };
    wrap.fn = fn;
    return this.on(name, wrap);
  }

  /** 移除处理器：off(name, fn) 移除指定；off(name) 移除该类型全部；off() 移除全部（含 onAny/onError/onEnd） */
  off(name, fn) {
    if (name === undefined) {
      this._handlers.clear();
      this._any = [];
      this._errors = [];
      this._ends = [];
      return this;
    }
    const list = this._handlers.get(name);
    if (!list) return this;
    const rest = fn ? list.filter(h => h !== fn && h.fn !== fn) : [];
    if (rest.length) this._handlers.set(name, rest); else this._handlers.delete(name);
    return this;
  }

  /** 监听所有事件，不区分类型（在具体类型的处理器之后调用） */
  onAny(fn) { this._checkArgs('', fn); this._any.push(fn); return this; }

  /** 监听解析器自身的错误：JSON 解析失败、处理器抛出的异常。fn(err, evt) */
  onError(fn) { this._checkArgs('', fn); this._errors.push(fn); return this; }

  /** 监听流结束（end() 被调用，或 write(null)） */
  onEnd(fn) { this._checkArgs('', fn); this._ends.push(fn); return this; }

  // ----------------------------------------------------------------------
  // 输入
  // ----------------------------------------------------------------------

  /**
   * 写入一块数据，返回本次解析出的事件数组（没有则为空数组）。
   * 可直接作为 sseCallback 的处理逻辑；传入 null/undefined 等价于 end()。
   * 同一实例请保持输入类型一致（全 Buffer 或全 string）。
   * @param {Buffer|Uint8Array|string|null} chunk
   * @returns {object[]}
   */
  write(chunk) {
    if (chunk === null || chunk === undefined) return this.end();

    let text;
    if (typeof chunk === 'string') {
      text = chunk;
    } else if (chunk instanceof Uint8Array) {
      // StringDecoder 会缓存被切断的多字节字符，等下一块补全
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      text = this._decoder.write(buf);
    } else {
      throw new TypeError('SSEParser.write: chunk 必须是 Buffer、Uint8Array 或 string');
    }

    return this._finish(this._parse(text, false));
  }

  /**
   * 结束一条流：冲刷缓存、触发 onEnd。按规范，没有以空行收尾的最后一个事件会被丢弃。
   * 结束后实例可继续用于下一条流；lastEventId / retry 保留，需要清空请用 reset()。
   * @returns {object[]} 冲刷出的事件（通常为空）
   */
  end() {
    const out = this._parse(this._decoder.end(), true);
    this._resetStream();
    this._call(this._ends);
    return this._finish(out);
  }

  /** 完全复位：清空流状态以及 lastEventId / retry，处理器保留 */
  reset() {
    this._resetStream();
    this.lastEventId = '';
    this.retry = null;
    return this;
  }

  // ----------------------------------------------------------------------
  // 内部实现
  // ----------------------------------------------------------------------

  _checkArgs(name, fn) {
    if (typeof name !== 'string') throw new TypeError('SSEParser: 事件名必须是字符串');
    if (typeof fn !== 'function') throw new TypeError('SSEParser: 处理器必须是函数');
  }

  _resetStream() {
    this._decoder = new StringDecoder('utf8');
    this._parts = [];      // 尚未遇到换行的残余文本片段（遇到换行再合并，避免长行被切成小块时反复拼接）
    this._held = false;    // 残余文本末尾是否留着一个孤立的 \r（等下一块判断是不是 \r\n）
    this._started = false; // 是否已处理过流的第一块（用于去掉 BOM）
    this._event = '';
    this._data = [];
    this._raw = [];
    this._retry = undefined;
  }

  /** 把文本按行切开并逐行处理；final 为 true 时结尾的 \r 视为完整换行 */
  _parse(text, final) {
    const out = [];

    if (!this._started && text.length) {
      this._started = true;
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // 流开头的 BOM 忽略
    }

    // 快路径：这一块里没有换行，也没有待判断的 \r，只缓存，不拼接也不扫描
    if (!final && !this._held && !NEWLINE.test(text)) {
      if (text) this._parts.push(text);
      return out;
    }

    const s = this._parts.length ? this._parts.join('') + text : text;
    this._parts = [];
    this._held = false;

    const re = /\r\n|\r|\n/g; // 每次新建，避免处理器里重入时共享 lastIndex
    let pos = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      // 块末尾孤立的 \r 可能是被拆开的 \r\n，留到下一块再判断
      if (m[0] === '\r' && m.index + 1 === s.length && !final) { this._held = true; break; }
      this._line(s.slice(pos, m.index), out);
      pos = m.index + m[0].length;
    }
    if (pos < s.length) this._parts.push(s.slice(pos));
    return out;
  }

  _line(line, out) {
    if (line === '') {
      this._dispatch(out); // 空行：一个事件结束
      return;
    }
    if (line[0] === ':') return; // 注释行（常用作心跳）：不属于事件内容，也不进 raw，否则没有空行收尾的心跳流会让 raw 无限增长
    this._raw.push(line);

    const idx = line.indexOf(':');
    let field = line;
    let value = '';
    if (idx !== -1) {
      field = line.slice(0, idx);
      value = line.slice(idx + 1);
      if (value[0] === ' ') value = value.slice(1); // 冒号后只去掉一个空格
    }

    switch (field) {
      case 'event': this._event = value; break;
      case 'data': this._data.push(value); break;
      case 'id':
        if (!value.includes('\0')) this.lastEventId = value;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) this.retry = this._retry = parseInt(value, 10);
        break;
      default: break; // 未知字段忽略
    }
  }

  _dispatch(out) {
    // 没有 data 行的事件块不触发（规范），但 id / retry 的效果已经生效
    const hasData = this._data.length > 0;
    const evt = hasData ? {
      event: this._event || DEFAULT_EVENT,
      content: this._data.join('\n'),
      id: this.lastEventId,
      retry: this._retry,
      raw: this._raw.join('\n')
    } : null;

    this._event = '';
    this._data = [];
    this._raw = [];
    this._retry = undefined;
    if (!evt) return;

    if (this.options.json) {
      try {
        evt.content = JSON.parse(evt.content);
      } catch (err) {
        evt.error = err;
        this._raise(err, evt, false);
      }
    }

    out.push(evt);
    this._call(this._handlers.get(evt.event), evt);
    this._call(this._any, evt);
  }

  /** 依次调用处理器；处理器抛出的异常转给 onError，无人接管则处理完本块后抛出 */
  _call(list, evt) {
    if (!list) return;
    for (const fn of list.slice()) {
      try {
        fn(evt);
      } catch (err) {
        this._raise(err, evt, true);
      }
    }
  }

  /** fatal 为 true 表示是使用者代码的异常，没有 onError 时不能吞掉 */
  _raise(err, evt, fatal) {
    if (this._errors.length) {
      for (const fn of this._errors.slice()) {
        try {
          fn(err, evt);
        } catch (e) {
          if (!this._pending) this._pending = e;
        }
      }
    } else if (fatal && !this._pending) {
      this._pending = err;
    }
  }

  _finish(out) {
    if (this._pending) {
      const err = this._pending;
      this._pending = null;
      throw err;
    }
    return out;
  }
}

module.exports = SSEParser;
