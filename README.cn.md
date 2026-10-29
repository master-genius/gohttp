# GoHttp - 高性能 Node.js 网络请求库

**GoHttp** 是一个专为生产环境设计的 Node.js HTTP/1.1 和 HTTP/2 客户端库。它专注于**低内存占用**、**流式 I/O** 和**高并发性能**。

内置了三款强大的命令行工具（`httpcmd`, `httpbench`, `httpab`），覆盖了从接口调试到大规模压力测试的全场景需求。

## 🚀 核心特性

*   **双协议支持**：无缝支持 HTTP/1.1 (Agent 复用) 和 HTTP/2 (Session 复用)。
*   **零内存积压**：文件上传和下载采用全链路流式（Streaming）处理，GB 级文件传输内存占用仅 MB 级。
*   **连接池管理**：内置智能 Agent 管理，解决高并发下的端口耗尽和握手开销问题。
*   **安全性**：支持 HTTPS 证书配置，提供安全的忽略证书模式（不污染全局环境）。
*   **工程化 CLI**：开箱即用的调试与压测工具箱。

---

## 📦 安装与引入


**安装**

```
npm i gohttp
```


```javascript
const { 
  hcli,          // HTTP/1.1 默认实例
  http2Connect,  // HTTP/2 连接工厂
  h2cli,         // HTTP/2 辅助实例
  GoHttp,        // HTTP/1.1 类
  GoHttp2,       // HTTP/2 类
  SSEParser      // 可选的 SSE 解析辅助类
} = require('./index.js');
```

---

## 📖 库 API 使用指南

### 1. HTTP/1.1 请求 (hcli)

适用于常规 REST API 调用。

```javascript
// GET 请求
const res = await hcli.get('https://api.example.com/users?id=1');
console.log(res.status, res.json());

// POST JSON
await hcli.post({
  url: 'https://api.example.com/login',
  body: { user: 'admin', pass: '123' } // 自动设置 Content-Type: application/json
});

// 文件上传 (自动流式处理，支持 Multipart)
await hcli.up({
  url: 'https://api.example.com/upload',
  file: './video.mp4',
  name: 'file' // 表单字段名，默认 'file'
});

// 文件下载 (流式写入磁盘)
await hcli.download({
  url: 'https://cdn.example.com/image.png',
  dir: './downloads',
  progress: true // 显示进度条
});
```

### 2. HTTP/2 请求 (http2Connect)

适用于需要长连接、多路复用的高性能场景。

```javascript
// 1. 建立连接 (Session)
const client = http2Connect('https://http2.golang.org', {
  keepalive: true,
  verifyCert: false
});

try {
  // 2. 发送请求 (复用同一个 TCP 连接)
  const res1 = await client.get({ path: '/reqinfo' });
  console.log('Response 1:', res1.text());

  const res2 = await client.post({ 
    path: '/echo', 
    body: 'Hello H2' 
  });
  console.log('Response 2:', res2.text());

} finally {
  // 3. 关闭连接
  client.close();
}
```

### 3. 通用配置选项

无论是 `hcli` 还是 `GoHttp2`，都支持以下核心选项：

| 选项名 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `timeout` | Number | 35000 | 请求超时时间 (毫秒) |
| `headers` | Object | {} | 自定义请求头 |
| `verifyCert`| Boolean| true | 是否进行 HTTPS 证书验证，false表示忽略错误 (仅影响当前请求/连接) |
| `cert` | Path | - | 客户端证书路径 |
| `key` | Path | - | 客户端私钥路径 |

### 4. SSE 流式接收与 SSEParser

#### 4.1 接收流：`sseCallback`

给 `hcli`（HTTP/1.1）或 `GoHttp2`（HTTP/2）传入 `sseCallback`，响应体就会按数据块逐块交给回调，而不是缓存到结束：

```javascript
await hcli.get('https://api.example.com/stream', {
  sseCallback: (chunk, info) => {
    if (chunk === null) return;      // null 表示流已结束
    // info = { headers, status }
  }
});
```

| 选项 | 类型 | 说明 |
| :--- | :--- | :--- |
| `sseCallback` | Function | `(chunk, info)`。每收到一块数据调用一次，结束时再以 `chunk === null` 调用一次 |
| `sse` | Boolean | 响应的 `Content-Type` 含 `text/event-stream` 时按流处理；设置 `sse: true` 后 `text/plain` 也按流处理（服务端没设置正确类型时使用） |
| `encoding` | String | **仅在本地解码，不会发送给服务端。** 不设置：`chunk` 是 `Buffer`；设置（如 `'utf8'`）：`chunk` 是 `string`，被网络从中间切开的多字节字符会先缓存，等后半部分到达后再一起交出 |

注意：

*   没有 `sseCallback`，或响应不是流（例如 `4xx` 的 JSON 错误），请求按常规方式处理，用 `res.json()` / `res.text()` 读取。
*   流被 `sseCallback` 消费后，返回的 `res` 只带 `status`、`headers`、`ok`，其 `text()` / `json()` 为空。
*   普通响应的 `res.data` 始终是 `Buffer`；`encoding` 只影响 `res.text()` / `res.json()` 的默认解码方式。
*   **数据块不等于事件。** 网络可能在任意位置切开：UTF-8 字符中间、一行中间、一个事件中间；一块里也可能有多个事件。设置 `encoding` 只解决字符被切断的问题，要拿到完整事件请使用下面的 `SSEParser`，或自行做缓冲。

#### 4.2 解析事件：`SSEParser`

`SSEParser` 是可选的辅助类，遵循 [WHATWG EventSource 解析规则](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream)。每个实例有独立的状态（解码器、行缓冲、当前事件、`lastEventId`），所以**一条流用一个实例**。它不依赖 HTTP 客户端，在 `sseCallback` 里怎么调用由你决定。

```javascript
const { hcli, SSEParser } = require('gohttp');

const sse = new SSEParser({ json: true });

sse.on('message', (e) => console.log(e.content));           // 没有 event 字段的事件
sse.on('token',   (e) => process.stdout.write(e.content.text));
sse.on('error',   (e) => console.error('服务端报错:', e.content)); // 服务端的事件就叫 error 也没问题
sse.onError((err, evt) => console.error('解析器错误:', err.message));
sse.onEnd(() => console.log('\n结束'));

await hcli.post('https://api.example.com/chat', {
  body: { prompt: 'hello' },
  sseCallback: (chunk) => sse.write(chunk)   // Buffer、string、null（结束）都可以
});
```

不需要注册处理器时，直接使用返回值：

```javascript
let text = '';
await hcli.get(url, {
  sseCallback: (chunk) => {
    for (const e of sse.write(chunk)) text += e.content;   // write() 返回这一块解析出的事件
  }
});
```

HTTP/2 的用法完全一样：

```javascript
const client = http2Connect('https://api.example.com');
await client.post({ path: '/chat', body: { prompt: 'hello' }, sseCallback: (chunk) => sse.write(chunk) });
```

**消息对象**

| 字段 | 说明 |
| :--- | :--- |
| `event` | 事件类型。没有 `event:` 字段时为 `'message'`（`event: message` 与此等价） |
| `content` | `data:` 的文本，多行 `data:` 用 `\n` 连接；`json: true` 时为 `JSON.parse` 的结果 |
| `id` | 流中最近一次 `id:` 的值（即 `lastEventId`），会延续到后续事件 |
| `retry` | 本事件块声明了 `retry:` 时为重连间隔（毫秒），否则为 `undefined` |
| `raw` | 本事件块的原始文本行 |
| `error` | 仅在 `json: true` 且解析失败时存在（此时 `content` 保持原字符串） |

**构造选项**

| 选项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `json` | Boolean | false | 对每个 `content` 做 `JSON.parse`。失败时事件仍会交付，`content` 为原字符串、带 `event.error`，并触发 `onError` 处理器，不会抛异常。末尾带 `[DONE]` 这类非 JSON 结束标记的流，建议保持 `json: false`，自行 `JSON.parse` |

**方法**

| 方法 | 说明 |
| :--- | :--- |
| `write(chunk)` | 写入 `Buffer` / `Uint8Array` / `string`，返回这一块补全的事件数组（没有则为空数组）。`write(null)` 等价于 `end()`。同一实例请保持输入类型一致 |
| `end()` | 结束一条流：冲刷缓存、调用 `onEnd` 处理器、返回冲刷出的事件。之后实例可用于下一条流，`lastEventId` 和 `retry` 保留 |
| `reset()` | 全部清空，包括 `lastEventId` / `retry`，处理器保留 |
| `on(name, fn)` / `once(name, fn)` | 处理类型为 `name` 的事件。**`name` 可以是任意字符串**，包括 `error`、`end`、`message`。`fn(event)` |
| `off(name, fn)` | 移除指定处理器；`off(name)` 移除该类型全部；`off()` 移除所有处理器（含 `onAny` / `onError` / `onEnd`） |
| `onAny(fn)` | 处理所有事件，不区分类型，在具体类型的处理器之后调用 |
| `onError(fn)` | `fn(err, evt)`：JSON 解析失败、你的处理器抛出的异常 |
| `onEnd(fn)` | 流结束时调用 |

属性：`lastEventId`（字符串）、`retry`（数字或 `null`，服务端最近一次声明的值）。

**为什么 `error` / `end` 不会和服务端事件冲突**：服务端事件走 `on(name)`，解析器自身的生命周期走独立的 `onError()` / `onEnd()`，两者不在同一个名字空间，所以服务端发一个叫 `error` 的事件，只是一个普通事件。

**需要了解的行为**

*   换行可以是 `\n`、`\r\n` 或 `\r`，跨块拆开也能正确处理。块末尾的 `\r` 会等到下一块（它可能是 `\r\n` 的前半）或 `end()` 才处理。
*   注释行（`: ping`）被忽略；没有 `data:` 行的事件块不会交付。
*   流开头的 BOM 被忽略。
*   按规范，`end()` 时最后一个没有以空行收尾的事件会被丢弃。
*   处理器抛出异常时：没有注册 `onError`，会先把当前块处理完，再从 `write()` 重新抛出；注册了 `onError` 则交给它，解析继续。

---

## 🛠️ 命令行工具箱 (CLI)

本项目提供了三个层级的命令行工具，建议链接到系统 Path 使用。

### 1. `httpcmd` - 接口调试工具
> **定位**：功能验证、单次请求调试、查看详细 Header/Body。

**用法示例：**
```bash
# 查看接口返回详情 (Verbose 模式)
npx httpcmd -u https://www.baidu.com -v

# 测试 HTTP/2 接口 + JSON POST
npx httpcmd -u https://nghttp2.org/httpbin/post -t h2 -d '{"val":1}' -v

# 快速上传文件
npx httpcmd -u http://localhost:3000/upload -f ./test.jpg
```

**参数说明：**
*   `-v`: 显示响应 Body 和详细信息。
*   `-d <json>`: 发送 Body 数据。
*   `-f <path>`: 上传文件。

---

### 2. `httpbench` - 全信息压力测试
> **定位**：单进程并发测试，提供详细的 Latency (延迟) 统计、QPS 及成功率。适用于开发阶段的性能摸底。

**用法示例：**
```bash
# 并发 50，总请求 1000 次
npx httpbench -u http://127.0.0.1:8080 -c 50 -n 1000

# 测试 HTTP/2 性能
npx httpbench -u https://localhost:8443 -t h2 -c 100 -n 5000
```

**输出示例：**
```text
QPS: 4500.23, Success: 5000/5000
Latency: min=2ms, max=50ms, avg=12ms
```

---

### 3. `httpab` - 核动力压力测试 (Cluster)
> **定位**：利用多核 CPU 发起洪水攻击。专为服务器容量规划、极限 QPS 测试设计。性能可比肩 `ab` / `wrk`。

**用法示例：**
```bash
# 启动 8 个进程，每个进程 100 并发 (总并发 800)
# 发送 10万 次请求
npx httpab -u http://127.0.0.1:8080 -p 8 -c 100 -n 100000

# HTTP/2 极限压测 (建立 8 个 H2 Session 进行多路复用)
npx httpab -u https://127.0.0.1:8443 -t h2 -p 8 -c 200 -n 500000
```

**参数说明：**
*   `-p <num>`: 启动的 Worker 进程数 (建议设置为 CPU 核心数)。
*   `-c <num>`: **每个进程**的并发数。
*   `-n <num>`: 总请求数量。

---

## ⚙️ 架构设计

### 内存管理优化
*   **传统方式**：`fs.readFileSync` -> `Buffer.concat` -> `http.request`。上传 1GB 文件需要 2GB+ 内存。
*   **GoHttp 方式**：`fs.createReadStream` -> `pipe` -> `http.request`。上传 10GB 文件仅需占用几 MB Buffer 内存。

### 连接管理
*   **HTTP/1.1**：默认启用 `keep-alive` 连接池 (`maxSockets: 1024`)，避免 TIME_WAIT 耗尽系统端口。
*   **HTTP/2**：采用单 Session 持久化连接模型，遵循 RFC 7540 标准，最大化利用多路复用特性。

---

## 📝 License

MIT
