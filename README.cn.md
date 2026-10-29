# GoHttp - Node.js 的 HTTP/1.1 与 HTTP/2 客户端

**GoHttp** 是 Node.js 的 HTTP/1.1 和 HTTP/2 客户端库，侧重流式传输（文件上传下载、SSE）、连接复用，以及在两种协议下保持一致的 API。附带三个命令行工具（`httpcmd`、`httpbench`、`httpab`），用于接口调试和压力测试。

## 🚀 核心特性

*   **HTTP/1.1 与 HTTP/2**：HTTP/1.1 复用 keep-alive 连接；HTTP/2 使用一条持久、自动重连、支持多路复用的会话。
*   **流式上传与下载**：文件直接从磁盘读取、写入磁盘，内存占用不随文件大小增长。
*   **SSE（Server-Sent Events）**：逐块接收响应，可选用 `SSEParser` 解析为事件。
*   **TLS 选项**：可按实例或按请求跳过服务端证书校验；HTTP/1.1 支持客户端证书（双向认证）。
*   **命令行工具**：`httpcmd`（调试）、`httpbench` 和 `httpab`（压测）。

---

## 📦 安装与引入

```
npm i gohttp
```

```javascript
const {
  hcli,          // 开箱即用的 HTTP/1.1 客户端（默认配置）
  GoHttp,        // HTTP/1.1 客户端类
  http2Connect,  // 创建 HTTP/2 客户端：http2Connect(url, options)
  GoHttp2,       // HTTP/2 客户端类
  h2cli,         // { connect }，等同于 http2Connect
  SSEParser      // 可选的 SSE 解析辅助类
} = require('gohttp');
```

### 快速上手

```javascript
// HTTP/1.1：每次调用传完整 URL
const res = await hcli.get('https://api.example.com/users', { query: { page: 1 } });
if (res.ok) console.log(res.json());

// HTTP/2：先建立连接，之后只传路径
const client = http2Connect('https://api.example.com');
try {
  const r = await client.post({ path: '/login', body: { user: 'admin', pass: '123' } });
  console.log(r.status, r.json());
} finally {
  client.close();   // HTTP/2 客户端不关闭，进程不会退出
}
```

---

## 📖 HTTP/1.1 客户端

`hcli` 是使用默认配置的共享实例。需要不同的 TLS 配置时，用 `new GoHttp(options)` 创建自己的实例（见 [HTTPS 与证书](#-https-与证书)）。

### 发起请求

```javascript
await hcli.get(url, options);
await hcli.post(url, options);
await hcli.put(url, options);
await hcli.patch(url, options);
await hcli.delete(url, options);
await hcli.options(url, options);
await hcli.request(url, { method: 'GET', ...options });   // 通用写法
```

`url` 可以是：

*   完整的 URL 字符串：`'https://api.example.com/users?id=1'`。
*   Unix Socket URL：`'unix:/var/run/app.sock/api/ping'`（`.sock` 之后的部分是请求路径）。
*   Node.js `http.request` 选项对象（`{ protocol: 'https:', hostname, port, path }`）。注意**不支持** `{ url: '...' }` 这种写法：URL 一定要作为第一个参数传入。

```javascript
// 带查询参数和请求头的 GET
const res = await hcli.get('https://api.example.com/search', {
  query: { q: 'gohttp', page: 2 },          // 追加到 URL，与已有的查询字符串合并
  headers: { Authorization: 'Bearer xxx' }
});
console.log(res.status, res.json());

// POST JSON（自动设置 Content-Type: application/json）
await hcli.post('https://api.example.com/login', { body: { user: 'admin', pass: '123' } });

// POST 表单
await hcli.post('https://api.example.com/form', {
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: { name: 'gohttp', lang: 'js' }
});
```

### 请求选项

| 选项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `headers` | Object | `{}` | 请求头 |
| `query` | Object \| String | - | 查询参数，追加到 URL |
| `body` | Object \| String | - | 请求体，仅 `POST` / `PUT` / `PATCH` / `DELETE` 会发送，规则见下表 |
| `rawBody` | Buffer \| String | - | 原样发送，不会自动设置 `Content-Type`，发送二进制数据请用它 |
| `timeout` | Number | `35000` | 超时（毫秒），指这么长时间没有收到数据；`0` 表示不限制 |
| `redirect` | String | `'follow'` | `'follow'`（最多跟随 3 次）、`'manual'` 或 `'error'`，见 [重定向](#-重定向) |
| `verifyCert` | Boolean | 实例设置 | `false` 表示本次请求跳过服务端证书校验，`true` 表示强制校验；优先于实例的 `verifyCert` |
| `rejectUnauthorized` | Boolean | - | TLS 层面的同义写法，`false` 表示本次请求跳过服务端证书校验 |
| `cert`、`key`、`ca`、`pfx`、`passphrase` | - | - | 本次请求的 TLS 证书，见 [HTTPS 与证书](#-https-与证书) |
| `sseCallback` | Function | - | 以流的方式接收响应，见 [SSE](#-sse-流式接收与-sseparser) |
| `sse` | Boolean | - | 让 `text/plain` 响应也按 SSE 流处理 |
| `encoding` | String | - | 流数据块以及 `res.text()` / `res.json()` 的解码方式，见 [SSE](#-sse-流式接收与-sseparser) |

其余选项会原样传给 Node.js 的 `http.request` / `https.request`（例如 `agent`）。

**`body` 的发送规则**

| `body` | 实际发送 |
| :--- | :--- |
| Object | JSON。未设置 `Content-Type` 时自动加上 `application/json` |
| Object + `content-type: application/x-www-form-urlencoded` | URL 编码的表单 |
| String | 原样发送字符串（不会自动加 `Content-Type`） |
| Buffer | 原样发送（不会自动加 `Content-Type`），等同于 `rawBody` |

### 响应对象

```javascript
const res = await hcli.get(url);
```

| 属性 | 说明 |
| :--- | :--- |
| `status` | HTTP 状态码 |
| `ok` | 状态码为 200-299 时为 `true`（与 fetch 一致，`3xx` 为 `false`）。`4xx` / `5xx` **不会抛异常**，请检查 `ok` 或 `status` |
| `headers` | 响应头（Node.js 的 `res.headers`） |
| `url` | 产生该响应的请求地址（重定向之后是最终地址） |
| `redirected` | 至少跟随过一次重定向时为 `true`，见 [重定向](#-重定向) |
| `data` | 响应体，`Buffer` |
| `length` | 响应体字节数 |
| `text(encoding)` | 响应体字符串，`encoding` 默认取请求的 `encoding` 选项，再默认 `'utf8'` |
| `json(encoding)` | 对 `text()` 做 `JSON.parse`，响应体不是合法 JSON 时会抛出异常 |
| `blob()` | 等同于 `data` |
| `timeout` | 请求超时时为 `true`（此时 `ok` 为 `false`，`status` 为 `0`） |
| `error` | 正常响应时为 `null` |

响应体超过 100 MB 会以 `Response body too large` 拒绝；大文件请使用 [`download`](#下载)。

### 上传

文件以 `multipart/form-data` 从磁盘流式发送，MIME 类型按文件扩展名推断（无法识别时为 `application/octet-stream`）。`upload` 固定使用 `POST`。

```javascript
// 单个文件；name 是表单字段名（默认 "file"）
await hcli.up('https://api.example.com/upload', { file: './video.mp4', name: 'file' });

// 多个文件加额外表单字段
await hcli.upload('https://api.example.com/upload', {
  files: { photos: ['./a.jpg', './b.jpg'], doc: './c.pdf' },   // 字段名 -> 路径或路径数组
  form: { title: 'holiday' }
});
```

### 下载

```javascript
await hcli.download('https://cdn.example.com/files/report.pdf', {
  dir: './downloads',     // 保存目录，不存在会自动创建（默认 "./"）
  progress: true          // 打印下载百分比（需要响应带 Content-Length）
});
```

*   文件名取自 `Content-Disposition` 响应头（按 RFC 6266 / 8187 解析：`filename*` 优先于 `filename`，支持 UTF-8 和 ISO-8859-1，引号内可含 `;` 和 `\"`），没有则用 MD5 作为文件名。`filename="..."` 里直接放的 UTF-8 字节（Node 会按 latin1 读成乱码）会按 UTF-8 还原；不是合法 UTF-8 的（如真正的 latin1 文件名）保持原样。服务端给的名字只取最后一段（`../x`、`a/b`、`..\x` 都只保留 `x`、`b`、`x`），文件始终写在 `dir` 里；取不出可用名字（空、`.`、`..`）时同样用 MD5 名。文件已存在时不会覆盖，而是加上 `<时间戳>-` 前缀。创建文件是原子操作（`O_EXCL`），并发下载同名文件（包括多个进程同时写同一目录）互不覆盖，仍冲突时再追加一段随机串；目标位置有符号链接时也不会顺着链接写到别处。
*   Promise 完成时的值是 `true`（不返回保存路径）；跟随完重定向后状态码仍 `>= 300` 时以 `Download failed: <状态码>` 拒绝（见 [重定向](#-重定向)）。
*   `timeout` 与普通请求相同：这么长时间没有收到数据即超时（默认 35 秒，`0` 表示不限制）。超时不会抛异常，而是返回 `{ ok: false, timeout: true, error, status: 0, path }`，其中 `path` 是已下载的半截文件路径（文件还没创建时没有该字段）。
*   连接中途断开、写文件失败时以错误拒绝。
*   中断（超时、连接断开、写文件失败）后，半截文件默认**保留**，可以拿它自行做断点续传。传 `cleanPartial: true` 则自动删除。注意：再次下载同名文件时，因为文件已存在，会另存为带时间戳前缀的新文件，不会接着原文件写。

### 基础地址客户端：`connect`

`hcli.connect(baseUrl)` 返回绑定了主机和路径前缀的小客户端，请求参数是 `{ path, query, headers, body, ... }` 对象。

```javascript
const api = hcli.connect('https://api.example.com/v1');
api.setHeader('Authorization', 'Bearer xxx');

const list = await api.get({ path: '/users', query: { page: 1 } });   // GET /v1/users?page=1
await api.post({ path: '/users', body: { name: 'tom' } });            // POST /v1/users
```

同样提供 `put`、`patch`、`delete`、`options`、`up`、`upload`、`download`。请求里传 `withoutPrefix: true` 可以不加前缀。

### 转发：`transmit`

`hcli.transmit(url, { method, headers, rawbody, timeout })` 把 `rawbody` 原封不动发出，并返回同样的响应对象，适合做代理转发。

---

## 📖 HTTP/2 客户端

```javascript
const client = http2Connect('https://api.example.com/v1', { timeout: 20000 });   // 或：new GoHttp2(url, options)
try {
  const res = await client.get({ path: '/users', query: { page: 1 } });
  console.log(res.status, res.json());
} finally {
  client.close();
}
```

*   客户端创建后立即建立连接，**所有请求共用这一条连接**（多路复用），可以放心并发发送大量请求。
*   URL 里的路径会作为前缀：`http2Connect('https://host/v1')` 后，`client.get({ path: '/users' })` 请求的是 `/v1/users`。传 `withoutPrefix: true` 可以不加前缀。
*   一定要调用 `close()`，否则进程不会退出。
*   连接断开期间发出的请求会等待连接恢复，等待上限由 `connectTimeout` 控制（默认 5 秒）。超时后以最近一次的连接错误（如 `ECONNREFUSED`）拒绝，没有则为 `Connection timeout or failed`。

### 客户端选项

| 选项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `verifyCert` | Boolean | `true` | `false` 表示整条连接跳过服务端证书校验 |
| `rejectUnauthorized` | Boolean | `true` | 同上，TLS 层面的写法（`verifyCert: false` 会自动将其设为 `false`） |
| `timeout` | Number | `35000` | 请求默认超时（毫秒）；`0` 表示不限制 |
| `cert`、`key`、`ca`、`pfx`、`passphrase` | - | - | 客户端证书与自定义 CA，见 [HTTPS 与证书](#-https-与证书) |
| `connect` | Object | - | 原样传给 Node.js `http2.connect` 的连接选项，见下文 |
| `keepalive` | Boolean | `true` | 连接断开后自动重连 |
| `reconnDelay` | Number | `1000` | 重连前的等待时间（毫秒） |
| `connectTimeout` | Number | `5000` | 连接断开期间，请求等待连接恢复的上限（毫秒）；`0` 表示一直等。`keepalive: false` 的客户端不会重连，此时 `0` 在连不上时直接失败 |
| `maxBody` | Number | `209715200` | 响应体上限（字节），超过则以 `Response too large` 拒绝 |
| `checkServerIdentity` | Function | - | 自定义 TLS 服务端身份校验 |
| `debug` | Boolean | `false` | 打印连接事件日志 |

**`connect`：完整的连接选项**

`connect` 对象会原样交给 Node.js 的 `http2.connect`。Node.js 的这个函数把 TLS 选项（`servername`、`minVersion`、`ciphers` 等）和 HTTP/2 会话选项（`settings`、`maxSessionMemory`、`remoteCustomSettings` 等）放在**同一个对象**里，全部可用，具体含义请查阅 Node.js 官方文档的 `http2.connect()` 一节。

```javascript
const client = http2Connect('https://api.example.com', {
  timeout: 20000,                       // gohttp 的选项：请求超时
  connect: {                            // Node.js 的连接选项
    servername: 'api.example.com',
    minVersion: 'TLSv1.3',
    settings: { maxConcurrentStreams: 50 }
  }
});
```

*   `connect` 里的值优先于 gohttp 自己的同类选项。
*   `connect.settings` 与默认值（关闭服务端推送、6 MB 初始窗口）合并，只写要改的项即可。
*   gohttp 自己的选项（`timeout`、`keepalive`、`debug` 等）不要放进 `connect`：例如 `connect.timeout` 是 socket 层的另一个含义，与请求超时无关。

### 方法与请求选项

```javascript
await client.get({ path, ...options });      // 同类方法：post、put、patch、delete
await client.request({ method: 'OPTIONS', path });   // 任意方法
await client.up({ path, file, name });       // 上传单个文件
await client.upload({ path, files, form });  // 上传多个文件和表单字段
await client.download({ path, dir, progress });
client.close();
```

请求选项都放在同一个对象里：

| 选项 | 说明 |
| :--- | :--- |
| `path` | 请求路径（默认 `/`） |
| `method` | HTTP 方法（便捷方法会自动设置） |
| `headers`、`query`、`timeout`、`withoutPrefix` | 含义与 HTTP/1.1 相同（`timeout` 默认取客户端的 `timeout`） |
| `redirect` | `'follow'`（默认，HTTP/2 下只跟随同源）、`'manual'` 或 `'error'`，见 [重定向](#-重定向) |
| `body` | Object -> JSON；String / Buffer -> 原样发送；`content-type: application/x-www-form-urlencoded` + Object -> URL 编码表单 |
| `rawBody` | Buffer 或 String，原样发送 |
| `sseCallback`、`sse`、`encoding` | 见 [SSE](#-sse-流式接收与-sseparser) |

`upload`、`up`、`download` 的用法与 HTTP/1.1 对应方法一致（见上文），区别是：`download` 完成时的值是 `{ ok: true, path }`（带保存后的文件路径），遇到无法跟随的 `>= 300` 状态码时以 `Download failed with status: <状态码>` 拒绝。`timeout`、`cleanPartial` 以及中断后的处理规则与 HTTP/1.1 相同。

### 响应对象

| 属性 | 说明 |
| :--- | :--- |
| `status` | HTTP 状态码 |
| `ok` | 状态码为 200-299 时为 `true`（与 fetch 一致，`3xx` 为 `false`）。`4xx` / `5xx` **不会抛异常** |
| `headers` | 响应头（名称为小写，包含 `:status` 伪头） |
| `url`、`redirected` | 与 HTTP/1.1 相同 |
| `data` | 响应体，`Buffer` |
| `text(encoding)`、`json(encoding)`、`blob()` | 与 HTTP/1.1 相同 |

HTTP/2 的响应没有 `length` 属性。请求超时时，返回值带有 `timeout: true` 和 `error`（见 [错误与超时](#-错误与超时)）。

---

## 🔀 重定向

默认（`redirect: 'follow'`）会自动跟随带有可用 `Location` 的 `301`、`302`、`303`、`307`、`308` 响应，**每个请求最多跟随 3 次**。所有请求类型（`get` / `post` 等、`upload`、`download`、SSE）和两个协议都是这个上限。如果第 4 次仍返回重定向，会以 `ERR_TOO_MANY_REDIRECTS` 拒绝，之后不再发请求，所以循环（`A -> A`、`A -> B -> A`）发出 4 次请求就会结束。

| `redirect` | 行为 |
| :--- | :--- |
| `'follow'`（默认） | 按下文规则自动跟随 |
| `'manual'` | 不跟随，`3xx` 响应原样返回（`ok` 为 `false`，目标地址在 `headers.location`） |
| `'error'` | 遇到 `301` / `302` / `303` / `307` / `308` 就以 `ERR_REDIRECT` 拒绝（`err.status` 是状态码） |

取其他值会在发请求之前以 `Invalid redirect option` 拒绝。

*   **方法和 body**（与 fetch 一致）：`301` / `302` 把 `POST` 改成 `GET`；`303` 把 `GET` / `HEAD` 以外的方法都改成 `GET`，此时 body 以及 `content-type` / `content-length` 等头都会去掉。`307` / `308` 保持原方法并重新发送 body：JSON、表单、`rawBody` 原样重发，`multipart` 上传会重新读取文件，发出的字节与第一次完全一致。
*   **凭据**：HTTP/1.1 下重定向到**另一个源**（协议、主机或端口不同）时，会去掉 `authorization`、`cookie`、`proxy-authorization`、`host` 请求头（以及 `auth` / `servername` 选项），避免把令牌发给别的站点；同源跳转保留全部请求头。从 `http` 跳到 `https` 时，实例的证书选项（`cert`、`key`、`ca` 等）和 `verifyCert` 与普通 `https` 请求一样生效；`https` 跳到 `http` 同样会跟随。
*   **`Location`**：相对地址、绝对地址都可以。`Location` 里直接放的 UTF-8 字节（Node 会按 latin1 读成乱码）会先还原。
*   **不跟随**（原样返回）：`300`、`304`、`305`、`306`；以及没有 `Location`、`Location` 非法、或指向 `http` / `https` 以外协议的 `3xx`。
*   `timeout` 对每一跳单独计时。
*   响应带有 `url`（产生该响应的请求地址）和 `redirected`（至少重定向过一次时为 `true`）。
*   **`download`**：先跟随重定向，只保存最终响应，重定向响应不会产生任何文件。未被跟随的 `3xx`（包括 `redirect: 'manual'`）以下载失败的错误拒绝，也不会创建文件。
*   **SSE**：在流开始之前跟随重定向，`sseCallback` 只收到最终那条流。
*   **HTTP/2**：一个客户端只绑定一个源，所以只跟随**同源**的重定向（不会再次加上客户端的基础路径，`Location` 指向基础路径之外时就按它请求）。重定向到别的源无法复用这条连接：`3xx` 原样返回（`ok` 为 `false`，目标在 `headers.location`；`download` 则拒绝），由你决定怎么处理，例如再建一个 `http2Connect`。
*   `transmit()` 是低层转发，不会跟随重定向。

---

## 🔐 HTTPS 与证书

两个协议使用同样的证书选项：

| 选项 | 说明 |
| :--- | :--- |
| `cert`、`key` | 客户端证书和私钥（双向认证） |
| `ca` | 信任的 CA 证书，可以是数组。设置后**替代**系统默认的根证书 |
| `pfx`、`passphrase` | PKCS#12 格式的证书，以及私钥或 `pfx` 的口令 |
| `verifyCert` | `false` 表示不校验服务端证书（默认 `true`） |

`cert`、`key`、`ca`、`pfx` 的值可以是**文件路径**、**PEM 文本**或 **`Buffer`**。文件路径写错会立即抛出异常，不会静默地不发送证书。

| 位置 | HTTP/1.1 | HTTP/2 |
| :--- | :--- | :--- |
| 创建时设置 | `new GoHttp({ cert, key, ca })` | `http2Connect(url, { cert, key, ca })` |
| 单次请求设置 | 支持：`hcli.get(url, { cert, key, ca })` | **不支持**（见下文） |
| 跳过服务端证书校验 | 实例级 `verifyCert: false`；单次请求 `verifyCert: false`（或 `rejectUnauthorized: false`） | `http2Connect(url, { verifyCert: false })`（对整条连接生效） |

```javascript
const { GoHttp, http2Connect } = require('gohttp');

// HTTP/1.1 双向认证
const secure = new GoHttp({ cert: './client.pem', key: './client.key', ca: './ca.pem' });
await secure.get('https://internal.example.com/api');

// HTTP/1.1 单次请求
await hcli.get('https://internal.example.com/api', {
  cert: fs.readFileSync('./client.pem'),
  key: fs.readFileSync('./client.key')
});

// HTTP/2 双向认证
const client = http2Connect('https://internal.example.com', {
  cert: './client.pem', key: './client.key', ca: './ca.pem'
});
```

注意：

*   客户端证书与是否校验服务端证书互不影响：`verifyCert: false` 时，设置的客户端证书照常发送。
*   HTTP/1.1 单次请求也可以传 `verifyCert`，优先于实例设置（`false` 跳过校验，`true` 强制校验）；同时传了 `rejectUnauthorized` 时以 `verifyCert` 为准。
*   实例级的 `cert` / `key` 对字符串 URL 和 `{ protocol: 'https:', hostname, ... }` 形式的对象 URL 都生效。
*   信任私有 CA：传 `ca`，或设置环境变量 `NODE_EXTRA_CA_CERTS`（Node.js 的特性，对两个协议都有效）。
*   HTTP/2 的证书配置属于连接：TLS 握手在每条连接上只发生一次，所有请求共用，所以无法按请求区分。不同配置请创建不同的客户端。
*   HTTP/2 的 TLS 握手失败（例如服务端证书校验未通过）时，请求会以真实的错误拒绝，例如 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`。

---

## ⏱️ 错误与超时

| 情况 | HTTP/1.1 | HTTP/2 |
| :--- | :--- | :--- |
| 返回 `4xx` / `5xx` | 正常返回，`ok` 为 `false` | 相同 |
| 连接失败（拒绝、DNS、TLS 等） | 拒绝（`ECONNREFUSED` 等） | 拒绝（错误码为真实原因，如 `ECONNREFUSED`、`UNABLE_TO_VERIFY_LEAF_SIGNATURE`） |
| 超时（无论是否已收到响应头） | 正常返回 `{ ok: false, timeout: true, error, status: 0 }`，不含已收到的部分数据 | 相同 |
| 重定向超过 3 次 | 以 `ERR_TOO_MANY_REDIRECTS` 拒绝 | 相同 |
| 响应体超过上限 | 拒绝（`Response body too large`，固定 100 MB） | 拒绝（`Response too large`，由 `maxBody` 控制） |
| 请求带了 `sseCallback` | 见 [SSE 错误处理](#错误处理) | 相同 |

两个协议的默认超时都是 **35 秒**。它计算的是没有收到任何数据的时间，而不是总耗时，所以持续有数据到达的长响应不会超时。两个协议下传 `timeout: 0` 都可以关闭超时（HTTP/2 的客户端选项和单次请求都支持）。

---

## 📡 SSE 流式接收与 SSEParser

### 接收流：`sseCallback`

传入 `sseCallback` 后，响应体会逐块交给回调，而不是缓存到结束。HTTP/1.1 和 HTTP/2 用法一致：

```javascript
// HTTP/1.1
await hcli.get('https://api.example.com/stream', {
  encoding: 'utf8',
  sseCallback: (chunk, info) => {
    if (chunk === null) return;     // null：流已正常结束
    console.log(chunk);             // info = { headers, status }
  }
});

// HTTP/2
await client.get({ path: '/stream', encoding: 'utf8', sseCallback: (chunk, info) => { /* ... */ } });
```

| 选项 | 类型 | 说明 |
| :--- | :--- | :--- |
| `sseCallback` | Function | `(chunk, info)`：每收到一块数据调用一次；流**正常**结束时再以 `chunk === null` 调用一次 |
| `sse` | Boolean | 响应的 `Content-Type` 含 `text/event-stream` 时按流处理；设置 `sse: true` 后 `text/plain` 也按流处理（服务端没有返回正确类型时使用） |
| `encoding` | String | **仅在本地解码，不会发送给服务端。** 不设置：`chunk` 是 `Buffer`；设置（如 `'utf8'`）：`chunk` 是 `string`，被网络从中间切开的多字节字符会先缓存，等后半部分到达后再一起交出 |

*   响应不是流（例如 `4xx` 的 JSON 错误）时，请求按常规方式处理，用 `res.json()` / `res.text()` 读取。
*   流被 `sseCallback` 消费后，返回的 `res` 只带 `status`、`headers`、`ok`，其 `text()` / `json()` 为空。
*   普通响应的 `res.data` 始终是 `Buffer`；`encoding` 只影响 `res.text()` / `res.json()` 的默认解码方式。
*   **数据块不等于事件。** 网络可能在任意位置切开：UTF-8 字符中间、一行中间、一个事件中间，一块里也可能有多个事件。`encoding` 只解决字符被切断的问题。要拿到完整事件，请使用下面的 `SSEParser`，或自行做缓冲。

### 错误处理

请求带了 `sseCallback` 时，两个协议的行为一致：

| 情况 | 结果 |
| :--- | :--- |
| 流正常结束 | 完成；`sseCallback` 最后收到 `null` |
| 流传输过程中连接被重置或断开 | **拒绝**（HTTP/1.1 为 `ECONNRESET`，HTTP/2 为 `ERR_HTTP2_STREAM_ERROR`）；`sseCallback` **不会**收到 `null` |
| 超时（包括响应开始之前） | **拒绝**，错误对象带 `code === 'ETIMEDOUT'` 和 `timeout === true`；`sseCallback` 不会收到 `null` |
| 连接失败 | 拒绝 |

默认超时是 35 秒没有收到任何数据。如果服务端可能静默更久（例如模型思考时间较长），请让服务端定期发送注释行（`: ping`），或调大 `timeout`。

```javascript
try {
  await hcli.post(url, { body, encoding: 'utf8', sseCallback: (chunk) => sse.write(chunk) });
} catch (err) {
  if (err.timeout) console.error('流超时');
  else console.error('流失败:', err.code);
  sse.reset();                         // 复用解析器之前，清掉解析到一半的状态
}
```

### 解析事件：`SSEParser`

`SSEParser` 是可选的辅助类，遵循 [WHATWG EventSource 解析规则](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream)。每个实例有独立的状态，所以**一条流用一个实例**。它不依赖 HTTP 客户端，在 `sseCallback` 里怎么调用由你决定。

```javascript
const { hcli, SSEParser } = require('gohttp');

const sse = new SSEParser({ json: true });

sse.on('message', (e) => console.log(e.content));                 // 没有 event 字段的事件
sse.on('token',   (e) => process.stdout.write(e.content.text));   // event: token 的事件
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
    for (const e of sse.write(chunk)) text += e.content;   // write() 返回这一块补全的事件
  }
});
```

HTTP/2 的用法相同：

```javascript
await client.post({ path: '/chat', body: { prompt: 'hello' }, sseCallback: (chunk) => sse.write(chunk) });
```

**消息对象**

| 字段 | 说明 |
| :--- | :--- |
| `event` | 事件类型。没有 `event:` 字段时为 `'message'`（`event: message` 与此等价） |
| `content` | `data:` 的文本，多行 `data:` 用 `\n` 连接；`json: true` 时为 `JSON.parse` 的结果 |
| `id` | 流中最近一次 `id:` 的值（即 `lastEventId`），会延续到后续事件 |
| `retry` | 该事件声明了 `retry:` 时为重连间隔（毫秒），否则为 `undefined` |
| `raw` | 该事件块的字段行原文（用 `\n` 连接，不含注释行） |
| `error` | 仅在 `json: true` 且解析失败时存在（此时 `content` 保持原字符串） |

**构造选项**

| 选项 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `json` | Boolean | `false` | 对每个 `content` 做 `JSON.parse`。失败时事件仍会交付，`content` 为原字符串，带 `event.error`，并触发 `onError` 处理器，不会抛异常。末尾带 `[DONE]` 这类非 JSON 标记的流，建议保持 `json: false`，自行 `JSON.parse` |

**方法**

| 方法 | 说明 |
| :--- | :--- |
| `write(chunk)` | 写入 `Buffer` / `Uint8Array` / `string`，返回这一块补全的事件数组（没有则为空数组）。`write(null)` 等价于 `end()`。同一实例请保持输入类型一致 |
| `end()` | 结束一条流：冲刷缓存、调用 `onEnd` 处理器、返回冲刷出的事件。之后实例可解析下一条流，`lastEventId` 和 `retry` 保留 |
| `reset()` | 全部清空，包括 `lastEventId` 和 `retry`，处理器保留 |
| `on(name, fn)` / `once(name, fn)` | 处理类型为 `name` 的事件：`fn(event)`。`name` 可以是**任意字符串**，包括 `error`、`end`、`message`：服务端事件与解析器自己的 `onError` / `onEnd` 互不混淆 |
| `off(name, fn)` | 移除指定处理器；`off(name)` 移除该类型全部；`off()` 移除所有处理器（含 `onAny` / `onError` / `onEnd`） |
| `onAny(fn)` | 处理所有事件，不区分类型，在具体类型的处理器之后调用 |
| `onError(fn)` | `fn(err, evt)`：JSON 解析失败、你的处理器抛出的异常 |
| `onEnd(fn)` | 流结束时调用 |

属性：`lastEventId`（字符串）、`retry`（数字或 `null`，服务端最近一次发来的值）。

**需要了解的行为**

*   换行可以是 `\n`、`\r\n` 或 `\r`，跨块拆开也能正确处理。块末尾的 `\r` 会等到下一块（它可能是 `\r\n` 的前半）或 `end()` 才处理。
*   注释行（`: ping`）被忽略；没有 `data:` 行的事件不会交付。
*   流开头的 BOM 被忽略。
*   按规范，`end()` 时最后一个没有以空行收尾的事件会被丢弃。
*   处理器抛出异常时：没有注册 `onError`，会先把当前块处理完，再从 `write()` 重新抛出；注册了 `onError` 则交给它，解析继续。

---

## 🛠️ 命令行工具

执行 `npm i gohttp` 后，用 `npx httpcmd`、`npx httpbench`、`npx httpab` 运行（也可以 `npm i -g gohttp` 全局安装）。三个工具共用以下选项：

| 选项 | 说明 |
| :--- | :--- |
| `-u, --url <url>` | 目标 URL（必填）。HTTP/2 下 `http://` 和 `https://` 都可用 |
| `-t, --type <h1\|h2>` | 协议，默认 `h1` |
| `-m, --method <verb>` | HTTP 方法，默认 `GET` |
| `-d, --data <data>` | 请求体。合法 JSON 按 JSON 发送（自动设置 `content-type`），其他内容按普通字符串发送 |
| `-f, --file <path>` | 上传文件（方法自动变为 `POST`） |
| `-up, --upname <name>` | `-f` 使用的表单字段名，默认 `file` |
| `-H, --header <k:v>` | 额外的请求头，可重复使用 |
| `-i, --ignore-cv` | 忽略证书校验错误 |
| `-c, --conc <num>` | 并发数 |
| `-n, --num <num>` | 总请求数 |
| `-p, --proc <num>` | 工作进程数（`httpbench`、`httpab`；默认等于 CPU 核数） |
| `-v, --verbose` | 打印响应详情（`httpcmd`、`httpbench`） |
| `-h, --help` | 显示帮助（`httpcmd`、`httpbench`） |

`httpab` 只支持短选项。

### 1. `httpcmd` - 接口调试

发送一次请求，打印状态、耗时、大小和响应头。加 `-v` 打印响应体，请求失败时也会打印。`-c` 或 `-n` 大于 1 时，在单进程内进行并发压测并输出延迟统计。

```bash
# 发一次请求，显示响应体
npx httpcmd -u https://www.example.com -v

# HTTP/2 + JSON POST
npx httpcmd -u https://nghttp2.org/httpbin/post -t h2 -m POST -d '{"val":1}' -v

# 上传文件，附带自定义请求头
npx httpcmd -u http://localhost:3000/upload -f ./test.jpg -H 'X-Token: abc'

# 压测：并发 20，共 500 次请求，单进程
npx httpcmd -u http://127.0.0.1:8080/api -c 20 -n 500
```

```text
[Result]
Duration:    0.16 sec
Requests:    500 (Success: 500, Fail: 0)
QPS:         3148.80 req/sec
Latency:     min=1.70ms, max=22.65ms, avg=6.07ms
```

### 2. `httpbench` - 多进程压测

`-n` 为 1 或不传时只发一次请求（加 `-v` 显示响应头和响应体）；`-n` 大于 1 时启动 `-p` 个工作进程（默认等于 CPU 核数），每个进程 `-c` 并发，最后输出汇总。报告里的平均延迟是估算值。

```bash
# 2 个进程，每个进程并发 10，共 1000 次请求
npx httpbench -u http://127.0.0.1:8080/api -p 2 -c 10 -n 1000

# HTTP/2
npx httpbench -u https://localhost:8443 -t h2 -c 100 -n 5000
```

```text
=== Benchmark Result ===
Time Taken:   0.322 seconds
Total Reqs:   1000
Success:      1000
Failed:       0
QPS (RPS):    3106.38
Avg Latency:  6.44 ms (Estimated)
```

### 3. `httpab` - 轻量多进程压测

始终是压测模式，输出开销最小，适合服务器容量测试。`-n` 默认 100，`-p` 默认等于 CPU 核数，只支持短选项。

```bash
# 8 个进程，每个进程并发 100，共 100000 次请求
npx httpab -u http://127.0.0.1:8080 -p 8 -c 100 -n 100000

# HTTP/2：每个进程建立自己的会话
npx httpab -u https://127.0.0.1:8443 -t h2 -p 8 -c 200 -n 500000
```

```text
=== Benchmark Result ===
Time:    0.225 s
QPS:     4444.33
Success: 1000
Fail:    0
```

> 压测工具只有在 `ok` 为 true（状态码 200-299）时才算请求成功。`httpbench`、`httpab` 以及 `httpcmd` 的压测模式不跟随重定向（`redirect: 'manual'`），一次计量就是一次真实请求，`3xx` 算失败；`httpcmd` 发单个请求时会跟随。

---

## 📝 License

MIT
