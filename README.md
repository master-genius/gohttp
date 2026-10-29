# GoHttp - High-Performance Node.js Network Library

**GoHttp** is a production-ready HTTP/1.1 and HTTP/2 client library for Node.js. It is engineered for **low memory footprint**, **streaming I/O**, and **high concurrency**.

It includes three powerful command-line tools (`httpcmd`, `httpbench`, `httpab`) covering everything from API debugging to massive-scale stress testing.

## 🚀 Key Features

*   **Dual Protocol Support**: Seamless support for HTTP/1.1 (Agent reuse) and HTTP/2 (Session reuse).
*   **Zero Memory Bloat**: Full streaming support for file uploads and downloads. Transfer GB-sized files with only MB-sized memory usage.
*   **Connection Pooling**: Built-in smart Agent management to prevent port exhaustion and reduce handshake overhead.
*   **Security**: Supports HTTPS certificate configuration and provides a safe "ignore certificate" mode (scoped to the specific request, avoiding global environment pollution).
*   **Engineering CLI**: Out-of-the-box toolkit for debugging and benchmarking.

---

## 📦 Installation & Usage

**Install**

```
npm i gohttp
```

```javascript
const { 
  hcli,          // HTTP/1.1 Default Instance
  http2Connect,  // HTTP/2 Connection Factory
  h2cli,         // HTTP/2 Helper Instance
  GoHttp,        // HTTP/1.1 Class
  GoHttp2,       // HTTP/2 Class
  SSEParser      // Optional SSE parsing helper
} = require('./index.js');
```

---

## 📖 API Reference

### 1. HTTP/1.1 Requests (hcli)

Suitable for standard REST API calls.

```javascript
// GET Request
const res = await hcli.get('https://api.example.com/users?id=1');
console.log(res.status, res.json());

// POST JSON
await hcli.post({
  url: 'https://api.example.com/login',
  body: { user: 'admin', pass: '123' } // Auto-sets Content-Type: application/json
});

// File Upload (Streaming, supports Multipart)
await hcli.up({
  url: 'https://api.example.com/upload',
  file: './video.mp4',
  name: 'file' // Form field name, default is 'file'
});

// File Download (Streaming to disk)
await hcli.download({
  url: 'https://cdn.example.com/image.png',
  dir: './downloads',
  progress: true // Show progress bar
});
```

### 2. HTTP/2 Requests (http2Connect)

Suitable for high-performance scenarios requiring persistent connections and multiplexing.

```javascript
// 1. Establish Connection (Session)
const client = http2Connect('https://http2.golang.org', {
  keepalive: true,
  verifyCert: false
});

try {
  // 2. Send Requests (Multiplexing over the same TCP connection)
  const res1 = await client.get({ path: '/reqinfo' });
  console.log('Response 1:', res1.text());

  const res2 = await client.post({ 
    path: '/echo', 
    body: 'Hello H2' 
  });
  console.log('Response 2:', res2.text());

} finally {
  // 3. Close Connection
  client.close();
}
```

### 3. Common Configuration

Both `hcli` and `GoHttp2` support the following options:

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `timeout` | Number | 35000 | Request timeout (ms). |
| `headers` | Object | {} | Custom request headers. |
| `verifyCert`| Boolean| true | Verify HTTPS certificate, ignore the errors if verifyCert is false(Scoped to current request/connection). |
| `cert` | Path | - | Path to client certificate. |
| `key` | Path | - | Path to client private key. |

### 4. SSE Streaming & SSEParser

#### 4.1 Receiving a stream: `sseCallback`

Pass `sseCallback` to `hcli` (HTTP/1.1) or `GoHttp2` (HTTP/2) and the response body is delivered chunk by chunk instead of being buffered:

```javascript
await hcli.get('https://api.example.com/stream', {
  sseCallback: (chunk, info) => {
    if (chunk === null) return;      // null: the stream has ended
    // info = { headers, status }
  }
});
```

| Option | Type | Description |
| :--- | :--- | :--- |
| `sseCallback` | Function | `(chunk, info)`. Called for every piece of data, and once with `chunk === null` at the end. |
| `sse` | Boolean | A response is treated as a stream when `Content-Type` contains `text/event-stream`. Set `sse: true` to also accept `text/plain` (for servers that do not set the proper type). |
| `encoding` | String | **Local decoding only, it is never sent to the server.** Not set: `chunk` is a `Buffer`. Set (e.g. `'utf8'`): `chunk` is a `string`, and a multi-byte character cut in half by the network is held back until the rest arrives. |

Notes:

*   Without `sseCallback` (or when the response is not a stream, e.g. a `4xx` JSON error) the request behaves as usual and you read the body with `res.json()` / `res.text()`.
*   When the stream was consumed by `sseCallback`, the returned `res` carries `status`, `headers` and `ok`; its `text()` / `json()` are empty.
*   For ordinary responses `res.data` is always a `Buffer`. `encoding` only changes the default encoding of `res.text()` / `res.json()`.
*   **Chunks are not events.** The network may cut a chunk anywhere: in the middle of a UTF-8 character, a line, or an event, and one chunk may hold several events. Setting `encoding` only fixes the character problem; use `SSEParser` (below) or your own buffering to get complete events.

#### 4.2 Parsing events: `SSEParser`

`SSEParser` is an optional helper that follows the [WHATWG EventSource parsing rules](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream). Each instance owns its state (decoder, line buffer, current event, `lastEventId`), so **one instance per stream**. It does not depend on the HTTP client: how it is called inside `sseCallback` is up to you.

```javascript
const { hcli, SSEParser } = require('gohttp');

const sse = new SSEParser({ json: true });

sse.on('message', (e) => console.log(e.content));           // events without an `event:` field
sse.on('token',   (e) => process.stdout.write(e.content.text));
sse.on('error',   (e) => console.error('server says:', e.content)); // a server event named "error" is fine
sse.onError((err, evt) => console.error('parser error:', err.message));
sse.onEnd(() => console.log('\ndone'));

await hcli.post('https://api.example.com/chat', {
  body: { prompt: 'hello' },
  sseCallback: (chunk) => sse.write(chunk)   // Buffer, string or null (end) are all accepted
});
```

If you do not need handlers, just use the return value:

```javascript
let text = '';
await hcli.get(url, {
  sseCallback: (chunk) => {
    for (const e of sse.write(chunk)) text += e.content;   // write() returns the events parsed from this chunk
  }
});
```

HTTP/2 works exactly the same way:

```javascript
const client = http2Connect('https://api.example.com');
await client.post({ path: '/chat', body: { prompt: 'hello' }, sseCallback: (chunk) => sse.write(chunk) });
```

**The message object**

| Field | Description |
| :--- | :--- |
| `event` | Event type. `'message'` when the event has no `event:` field (`event: message` is the same thing). |
| `content` | The `data:` text; multiple `data:` lines are joined with `\n`. With `json: true` it is the `JSON.parse` result. |
| `id` | The latest `id:` value seen on the stream (`lastEventId`); it carries over to later events. |
| `retry` | Reconnection delay in ms if this event block declared `retry:`, otherwise `undefined`. |
| `raw` | The raw text lines of this event block. |
| `error` | Only present when `json: true` parsing failed (`content` then stays the original string). |

**Constructor**

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `json` | Boolean | false | `JSON.parse` every `content`. On failure the event is still delivered with the original string, `event.error` is set and `onError` handlers run; nothing is thrown. Streams that end with a non-JSON sentinel such as `[DONE]` are better handled with `json: false` and your own `JSON.parse`. |

**Methods**

| Method | Description |
| :--- | :--- |
| `write(chunk)` | Feed a `Buffer` / `Uint8Array` / `string`. Returns the array of events completed by this chunk (empty array if none). `write(null)` is the same as `end()`. Keep the input type the same within one instance. |
| `end()` | End the stream: flush buffers, call `onEnd` handlers, return the flushed events. The instance can then be used for the next stream; `lastEventId` and `retry` are kept. |
| `reset()` | Clear everything including `lastEventId` / `retry`. Handlers are kept. |
| `on(name, fn)` / `once(name, fn)` | Handle events of type `name`. **`name` is any string**, including `error`, `end` and `message`. `fn(event)`. |
| `off(name, fn)` | Remove one handler. `off(name)` removes all handlers of that type, `off()` removes every handler (including `onAny` / `onError` / `onEnd`). |
| `onAny(fn)` | Handle every event whatever its type, called after the type-specific handlers. |
| `onError(fn)` | `fn(err, evt)`: JSON parse failures and exceptions thrown by your handlers. |
| `onEnd(fn)` | Called when the stream ends. |

Properties: `lastEventId` (string) and `retry` (number or `null`, the latest value announced by the server).

**Why `error` / `end` do not clash with server events**: server events go through `on(name)`, while the parser's own lifecycle uses the separate `onError()` / `onEnd()`. They live in different places, so a server event called `error` is just an ordinary event.

**Behaviors worth knowing**

*   Line breaks may be `\n`, `\r\n` or `\r`, also when split across chunks. A `\r` at the very end of a chunk is held until the next chunk (it may be the first half of `\r\n`) or `end()`.
*   Comment lines (`: ping`) are ignored; an event block without any `data:` line is not delivered.
*   A leading BOM is ignored.
*   As the spec requires, the last event is dropped on `end()` if it was not terminated by a blank line.
*   If your handler throws and no `onError` handler is registered, the current chunk is still fully processed and then the exception is re-thrown from `write()`. With an `onError` handler it is passed there instead and parsing continues.

---

## 🛠️ CLI Toolkit

This project provides three tiers of command-line tools. It is recommended to link them to your system PATH.

### 1. `httpcmd` - Interface Debugger
> **Purpose**: Functional verification, single request debugging, viewing detailed Headers/Body.

**Examples:**
```bash
# View detailed response (Verbose mode)
npx httpcmd -u https://www.google.com -v

# Test HTTP/2 interface + JSON POST
npx httpcmd -u https://nghttp2.org/httpbin/post -t h2 -d '{"val":1}' -v

# Quick file upload
npx httpcmd -u http://localhost:3000/upload -f ./test.jpg
```

**Options:**
*   `-v`: Verbose output (show body and headers).
*   `-d <json>`: Send body data.
*   `-f <path>`: Upload a file.

---

### 2. `httpbench` - Full-Info Benchmark
> **Purpose**: Single-process concurrency testing. Provides detailed **Latency** statistics, QPS, and success rates. Ideal for performance profiling during development.

**Examples:**
```bash
# 50 concurrent connections, 1000 total requests
npx httpbench -u http://127.0.0.1:8080 -c 50 -n 1000

# Test HTTP/2 performance
npx httpbench -u https://localhost:8443 -t h2 -c 100 -n 5000
```

**Output Example:**
```text
QPS: 4500.23, Success: 5000/5000
Latency: min=2ms, max=50ms, avg=12ms
```

---

### 3. `httpab` - Cluster Stress Test
> **Purpose**: Uses multi-core CPUs to launch a "flood" attack. Designed for server capacity planning and maximum QPS testing. Comparable to `ab` or `wrk` in raw power.

**Examples:**
```bash
# Launch 8 processes, 100 concurrency per process (Total 800 concurrency)
# Send 100,000 requests
npx httpab -u http://127.0.0.1:8080 -p 8 -c 100 -n 100000

# HTTP/2 Extreme Stress Test (Establishes 8 H2 Sessions for multiplexing)
npx httpab -u https://127.0.0.1:8443 -t h2 -p 8 -c 200 -n 500000
```

**Options:**
*   `-p <num>`: Number of Worker processes (Recommend setting to CPU core count).
*   `-c <num>`: Concurrency **per process**.
*   `-n <num>`: Total number of requests.

---

## ⚙️ Architecture Design

### Memory Optimization
*   **Traditional Approach**: `fs.readFileSync` -> `Buffer.concat` -> `http.request`. Uploading a 1GB file requires 2GB+ RAM.
*   **GoHttp Approach**: `fs.createReadStream` -> `pipe` -> `http.request`. Uploading a 10GB file requires only a few MB of buffer memory.

### Connection Management
*   **HTTP/1.1**: Uses a `keep-alive` connection pool (`maxSockets: 1024`) by default to avoid exhausting system ports (TIME_WAIT).
*   **HTTP/2**: Adopts a single-session persistent connection model, complying with RFC 7540 to maximize multiplexing efficiency.

---

## 📝 License

MIT
