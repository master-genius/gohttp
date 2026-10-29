# GoHttp - HTTP/1.1 & HTTP/2 Client for Node.js

**GoHttp** is an HTTP/1.1 and HTTP/2 client library for Node.js. It focuses on streaming (file upload/download and SSE), connection reuse and an API that stays the same across both protocols. Three command-line tools (`httpcmd`, `httpbench`, `httpab`) are included for API debugging and load testing.

## 🚀 Features

*   **HTTP/1.1 and HTTP/2**: keep-alive connection reuse for HTTP/1.1; one persistent, auto-reconnecting session with multiplexing for HTTP/2.
*   **Streaming upload and download**: files are streamed from/to disk, so memory usage does not grow with file size.
*   **SSE (Server-Sent Events)**: stream the response chunk by chunk, and optionally parse it into events with `SSEParser`.
*   **TLS options**: skip server certificate verification per instance or per request, and client certificates (mutual TLS) for HTTP/1.1.
*   **CLI tools**: `httpcmd` (debug), `httpbench` and `httpab` (load test).

---

## 📦 Installation

```
npm i gohttp
```

```javascript
const {
  hcli,          // Ready-to-use HTTP/1.1 client (default settings)
  GoHttp,        // HTTP/1.1 client class
  http2Connect,  // Creates an HTTP/2 client: http2Connect(url, options)
  GoHttp2,       // HTTP/2 client class
  h2cli,         // { connect }, same as http2Connect
  SSEParser      // Optional SSE parsing helper
} = require('gohttp');
```

### Quick start

```javascript
// HTTP/1.1: pass the full URL on every call
const res = await hcli.get('https://api.example.com/users', { query: { page: 1 } });
if (res.ok) console.log(res.json());

// HTTP/2: connect once, then pass only the path
const client = http2Connect('https://api.example.com');
try {
  const r = await client.post({ path: '/login', body: { user: 'admin', pass: '123' } });
  console.log(r.status, r.json());
} finally {
  client.close();   // an HTTP/2 client keeps the process alive until it is closed
}
```

---

## 📖 HTTP/1.1 Client

`hcli` is a shared instance with default settings. Create your own instance with `new GoHttp(options)` when you need different TLS settings (see [HTTPS & Certificates](#-https--certificates)).

### Making requests

```javascript
await hcli.get(url, options);
await hcli.post(url, options);
await hcli.put(url, options);
await hcli.patch(url, options);
await hcli.delete(url, options);
await hcli.options(url, options);
await hcli.request(url, { method: 'GET', ...options });   // generic form
```

`url` can be:

*   A full URL string: `'https://api.example.com/users?id=1'`.
*   A Unix socket URL: `'unix:/var/run/app.sock/api/ping'` (everything after `.sock` is the request path).
*   An object of Node.js `http.request` options (`{ protocol: 'https:', hostname, port, path }`). Note that `{ url: '...' }` is **not** supported: always pass the URL as the first argument.

```javascript
// GET with query and headers
const res = await hcli.get('https://api.example.com/search', {
  query: { q: 'gohttp', page: 2 },          // appended to the URL, merged with an existing query string
  headers: { Authorization: 'Bearer xxx' }
});
console.log(res.status, res.json());

// POST JSON (Content-Type: application/json is set automatically)
await hcli.post('https://api.example.com/login', { body: { user: 'admin', pass: '123' } });

// POST form
await hcli.post('https://api.example.com/form', {
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: { name: 'gohttp', lang: 'js' }
});
```

### Request options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `headers` | Object | `{}` | Request headers. |
| `query` | Object \| String | - | Query string, appended to the URL. |
| `body` | Object \| String | - | Request body, only sent by `POST` / `PUT` / `PATCH` / `DELETE`. See the table below. |
| `rawBody` | Buffer \| String | - | Sent as is. No `Content-Type` is set for you. Use this for binary data. |
| `timeout` | Number | `35000` | Timeout in ms (no data for this long). `0` disables it. |
| `redirect` | String | `'follow'` | `'follow'` (at most 3 redirects), `'manual'` or `'error'`, see [Redirects](#-redirects). |
| `verifyCert` | Boolean | instance setting | `false` skips server certificate verification for this request, `true` forces it; overrides the instance `verifyCert`. |
| `rejectUnauthorized` | Boolean | - | The same at the TLS level: `false` skips server certificate verification for this request. |
| `cert`, `key`, `ca`, `pfx`, `passphrase` | - | - | TLS certificates for this request, see [HTTPS & Certificates](#-https--certificates). |
| `sseCallback` | Function | - | Receive the response as a stream, see [SSE](#-sse-streaming--sseparser). |
| `sse` | Boolean | - | Also treat a `text/plain` response as an SSE stream. |
| `encoding` | String | - | Decoding for stream chunks and for `res.text()` / `res.json()`, see [SSE](#-sse-streaming--sseparser). |

Any other option is passed through to Node.js `http.request` / `https.request` (for example `agent`).

**How `body` is sent**

| `body` | What is sent |
| :--- | :--- |
| Object | JSON. `Content-Type: application/json` is added unless you set one. |
| Object + `content-type: application/x-www-form-urlencoded` | URL-encoded form. |
| String | The string as is (no `Content-Type` added). |
| Buffer | Sent as is (no `Content-Type` added), same as `rawBody`. |

### Response

```javascript
const res = await hcli.get(url);
```

| Property | Description |
| :--- | :--- |
| `status` | HTTP status code. |
| `ok` | `true` when `status` is 200-299 (same as fetch, so a `3xx` is `false`). A `4xx` / `5xx` response does **not** throw, check `ok` or `status`. |
| `headers` | Response headers (Node.js `res.headers`). |
| `url` | Address of the request that produced this response (the final address after redirects). |
| `redirected` | `true` when at least one redirect was followed, see [Redirects](#-redirects). |
| `data` | Body as a `Buffer`. |
| `length` | Body size in bytes. |
| `text(encoding)` | Body as a string, `encoding` defaults to the `encoding` request option, then `'utf8'`. |
| `json(encoding)` | `JSON.parse` of `text()`. Throws if the body is not valid JSON. |
| `blob()` | Same as `data`. |
| `timeout` | `true` when the request timed out (then `ok` is `false` and `status` is `0`). |
| `error` | `null` for normal responses. |

Responses larger than 100 MB are rejected with `Response body too large`; use [`download`](#download) for large files.

### Upload

Files are streamed from disk with `multipart/form-data`; the MIME type is inferred from the file extension (`application/octet-stream` otherwise). `upload` always uses `POST`.

```javascript
// One file; "name" is the form field name (default "file")
await hcli.up('https://api.example.com/upload', { file: './video.mp4', name: 'file' });

// Several files and extra form fields
await hcli.upload('https://api.example.com/upload', {
  files: { photos: ['./a.jpg', './b.jpg'], doc: './c.pdf' },   // field -> path or array of paths
  form: { title: 'holiday' }
});
```

### Download

```javascript
await hcli.download('https://cdn.example.com/files/report.pdf', {
  dir: './downloads',     // target directory, created if missing (default "./")
  progress: true          // print the percentage (needs a Content-Length header)
});
```

*   The file name comes from the `Content-Disposition` header (parsed per RFC 6266 / 8187: `filename*` takes precedence over `filename`, UTF-8 and ISO-8859-1 are supported, a quoted value may contain `;` and `\"`); without it an MD5 name is used. UTF-8 bytes placed directly in `filename="..."` (which Node reads as latin1 mojibake) are restored as UTF-8; values that are not valid UTF-8 (e.g. a genuine latin1 name) are kept as is. Only the last path segment of the server-supplied name is kept (`../x`, `a/b` and `..\x` become `x`, `b` and `x`), so the file always lands inside `dir`; an unusable name (empty, `.`, `..`) also falls back to the MD5 name. If the file already exists, a `<timestamp>-` prefix is added instead of overwriting. File creation is atomic (`O_EXCL`): concurrent downloads of the same name, even from several processes into one directory, never overwrite each other (a random segment is added if the prefixed name collides too), and an existing symbolic link at the target is never followed.
*   The promise resolves to `true` (the path is not returned) and rejects with `Download failed: <status>` when the status is `>= 300` after redirects have been followed (see [Redirects](#-redirects)).
*   `timeout` works as for normal requests: no data for that long means a timeout (35 seconds by default, `0` disables it). A timeout does not throw; it resolves to `{ ok: false, timeout: true, error, status: 0, path }`, where `path` is the partly downloaded file (absent if the file was not created yet).
*   A connection that breaks midway, or a failed file write, rejects with the error.
*   After an interruption (timeout, broken connection, failed write) the partial file is **kept** by default, so you can resume the download yourself. Pass `cleanPartial: true` to delete it automatically. Note: downloading the same file name again saves a new file with a timestamp prefix (the file already exists), it does not continue the old one.

### Base-URL client: `connect`

`hcli.connect(baseUrl)` returns a small client bound to a host and a path prefix. Requests take `{ path, query, headers, body, ... }` objects.

```javascript
const api = hcli.connect('https://api.example.com/v1');
api.setHeader('Authorization', 'Bearer xxx');

const list = await api.get({ path: '/users', query: { page: 1 } });   // GET /v1/users?page=1
await api.post({ path: '/users', body: { name: 'tom' } });            // POST /v1/users
```

It also provides `put`, `patch`, `delete`, `options`, `up`, `upload` and `download`. Pass `withoutPrefix: true` in a request to skip the prefix.

### Forwarding: `transmit`

`hcli.transmit(url, { method, headers, rawbody, timeout })` sends `rawbody` untouched and returns the same response object, which is handy for proxies.

---

## 📖 HTTP/2 Client

```javascript
const client = http2Connect('https://api.example.com/v1', { timeout: 20000 });   // or: new GoHttp2(url, options)
try {
  const res = await client.get({ path: '/users', query: { page: 1 } });
  console.log(res.status, res.json());
} finally {
  client.close();
}
```

*   The connection is opened as soon as the client is created, and **all requests share it** (multiplexing), so send as many concurrent requests as you like.
*   The path of the URL becomes a prefix: with `http2Connect('https://host/v1')`, `client.get({ path: '/users' })` requests `/v1/users`. Use `withoutPrefix: true` to skip it.
*   Always call `close()`. Without it the process never exits.
*   A request made while the connection is down waits for it, up to `connectTimeout` (5 seconds by default). After that it rejects with the latest connection error (such as `ECONNREFUSED`), or `Connection timeout or failed` if there is none.

### Client options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `verifyCert` | Boolean | `true` | `false` skips server certificate verification for the whole connection. |
| `rejectUnauthorized` | Boolean | `true` | Same as above at the TLS level (set to `false` automatically by `verifyCert: false`). |
| `timeout` | Number | `35000` | Default request timeout in ms. `0` disables it. |
| `cert`, `key`, `ca`, `pfx`, `passphrase` | - | - | Client certificate and custom CA, see [HTTPS & Certificates](#-https--certificates). |
| `connect` | Object | - | Connection options passed as is to Node.js `http2.connect`, see below. |
| `keepalive` | Boolean | `true` | Reconnect automatically after the connection drops. |
| `reconnDelay` | Number | `1000` | Delay before reconnecting, in ms. |
| `connectTimeout` | Number | `5000` | How long a request waits for the connection to come back while it is down, in ms. `0` waits indefinitely. A client with `keepalive: false` does not reconnect, so `0` fails right away if it cannot connect. |
| `maxBody` | Number | `209715200` | Largest response body (bytes). Larger responses reject with `Response too large`. |
| `checkServerIdentity` | Function | - | Custom TLS server identity check. |
| `debug` | Boolean | `false` | Log connection events. |

**`connect`: the full set of connection options**

The `connect` object is handed as is to Node.js `http2.connect`. That function takes TLS options (`servername`, `minVersion`, `ciphers`, ...) and HTTP/2 session options (`settings`, `maxSessionMemory`, `remoteCustomSettings`, ...) in **one object**, and all of them work here. See the `http2.connect()` section of the official Node.js documentation for their meaning.

```javascript
const client = http2Connect('https://api.example.com', {
  timeout: 20000,                       // a gohttp option: request timeout
  connect: {                            // Node.js connection options
    servername: 'api.example.com',
    minVersion: 'TLSv1.3',
    settings: { maxConcurrentStreams: 50 }
  }
});
```

*   Values in `connect` win over gohttp's own equivalent options.
*   `connect.settings` is merged with the defaults (server push off, 6 MB initial window): give only the entries you want to change.
*   Keep gohttp's own options (`timeout`, `keepalive`, `debug`, ...) out of `connect`: for example `connect.timeout` is a different, socket-level setting and has nothing to do with the request timeout.

### Methods and request options

```javascript
await client.get({ path, ...options });      // also: post, put, patch, delete
await client.request({ method: 'OPTIONS', path });   // any method
await client.up({ path, file, name });       // upload one file
await client.upload({ path, files, form });  // upload several files and fields
await client.download({ path, dir, progress });
client.close();
```

Request options are given in one object:

| Option | Description |
| :--- | :--- |
| `path` | Request path (default `/`). |
| `method` | HTTP method (set by the helper methods). |
| `headers`, `query`, `timeout`, `withoutPrefix` | Same meaning as on HTTP/1.1 (default `timeout` is the client's `timeout`). |
| `redirect` | `'follow'` (default, same-origin only on HTTP/2), `'manual'` or `'error'`, see [Redirects](#-redirects). |
| `body` | Object -> JSON, String / Buffer -> sent as is, `content-type: application/x-www-form-urlencoded` + Object -> URL-encoded form. |
| `rawBody` | Buffer or String, sent as is. |
| `sseCallback`, `sse`, `encoding` | See [SSE](#-sse-streaming--sseparser). |

`upload`, `up` and `download` work like their HTTP/1.1 counterparts (see above) with these differences: `download` resolves to `{ ok: true, path }` with the saved file path and rejects with `Download failed with status: <status>` for `>= 300` that cannot be followed. `timeout`, `cleanPartial` and the handling of interruptions are the same as on HTTP/1.1.

### Response

| Property | Description |
| :--- | :--- |
| `status` | HTTP status code. |
| `ok` | `true` when `status` is 200-299 (same as fetch, so a `3xx` is `false`). A `4xx` / `5xx` response does **not** throw. |
| `headers` | Response headers (lower-case names; includes the `:status` pseudo header). |
| `url`, `redirected` | Same as on HTTP/1.1. |
| `data` | Body as a `Buffer`. |
| `text(encoding)`, `json(encoding)`, `blob()` | Same as HTTP/1.1. |

HTTP/2 responses have no `length` property. When a request times out, the result carries `timeout: true` and `error` (see [Errors & Timeouts](#-errors--timeouts)).

---

## 🔀 Redirects

By default (`redirect: 'follow'`) a `301`, `302`, `303`, `307` or `308` response that has a usable `Location` is followed automatically, **at most 3 times per request**. The limit is the same for every request type (`get` / `post` / ..., `upload`, `download`, SSE) on both protocols. If a 4th redirect comes back, the call rejects with `ERR_TOO_MANY_REDIRECTS` and nothing more is requested, so a loop (`A -> A`, `A -> B -> A`) ends after 4 requests.

| `redirect` | Behavior |
| :--- | :--- |
| `'follow'` (default) | Follow redirects as described below. |
| `'manual'` | Never follow. The `3xx` response is returned as is (`ok` is `false`, the target is in `headers.location`). |
| `'error'` | Any `301` / `302` / `303` / `307` / `308` response rejects with `ERR_REDIRECT` (`err.status` is the status code). |

Any other value rejects with `Invalid redirect option` before a request is sent.

*   **Method and body** (same as fetch): `301` / `302` turn `POST` into `GET`; `303` turns everything except `GET` / `HEAD` into `GET`. The body and its `content-type` / `content-length` headers are dropped then. `307` / `308` keep the method and send the body again: JSON, form and `rawBody` bodies as they were, `multipart` uploads are read from the files again and are byte-for-byte identical to the first send.
*   **Credentials**: on HTTP/1.1, a redirect to **another origin** (scheme, host or port differs) drops `authorization`, `cookie`, `proxy-authorization` and `host` from the headers (and the `auth` / `servername` options), so tokens are never sent to another site. Redirects within one origin keep every header. From `http` to `https` the instance certificate options (`cert`, `key`, `ca`, ...) and `verifyCert` apply as for any `https` request; `https` to `http` is followed too.
*   **`Location`**: relative and absolute values both work. UTF-8 bytes placed directly in `Location` (which Node reads as latin1) are restored first.
*   **Not followed** (returned as is): `300`, `304`, `305`, `306`; and any `3xx` without a `Location`, with an invalid one, or pointing to a scheme other than `http` / `https`.
*   `timeout` applies to every hop on its own.
*   The response has `url` (the address of the request that produced it) and `redirected` (`true` after at least one redirect).
*   **`download`**: redirects are followed first and only the final response is saved; no file is created for the redirect responses. A `3xx` that is not followed (including `redirect: 'manual'`) rejects with the usual download error and creates no file.
*   **SSE**: redirects are followed before the stream starts, `sseCallback` only receives the final stream.
*   **HTTP/2**: a client is bound to one origin, so only redirects **to the same origin** are followed (the base path of the client is not added again; a `Location` outside it is requested as it is). A redirect to another origin cannot reuse the connection: the `3xx` is returned as is (`ok` is `false`, target in `headers.location`; a `download` rejects), and you decide what to do with it, for example with another `http2Connect`.
*   `transmit()` is low-level forwarding and never follows redirects.

---

## 🔐 HTTPS & Certificates

Both protocols use the same certificate options:

| Option | Description |
| :--- | :--- |
| `cert`, `key` | Client certificate and private key (mutual TLS). |
| `ca` | Trusted CA certificate(s), may be an array. When set it **replaces** the default system roots. |
| `pfx`, `passphrase` | A PKCS#12 certificate, and the passphrase of the private key or `pfx`. |
| `verifyCert` | `false` skips server certificate verification (default `true`). |

The value of `cert`, `key`, `ca` and `pfx` may be a **file path**, **PEM text** or a **`Buffer`**. A wrong file path throws immediately instead of silently sending no certificate.

| Where | HTTP/1.1 | HTTP/2 |
| :--- | :--- | :--- |
| When creating | `new GoHttp({ cert, key, ca })` | `http2Connect(url, { cert, key, ca })` |
| On a single request | Supported: `hcli.get(url, { cert, key, ca })` | **Not supported** (see below) |
| Skip server certificate verification | `verifyCert: false` on the instance; `verifyCert: false` (or `rejectUnauthorized: false`) on a single request | `http2Connect(url, { verifyCert: false })` (the whole connection) |

```javascript
const { GoHttp, http2Connect } = require('gohttp');

// HTTP/1.1 mutual TLS
const secure = new GoHttp({ cert: './client.pem', key: './client.key', ca: './ca.pem' });
await secure.get('https://internal.example.com/api');

// HTTP/1.1 single request
await hcli.get('https://internal.example.com/api', {
  cert: fs.readFileSync('./client.pem'),
  key: fs.readFileSync('./client.key')
});

// HTTP/2 mutual TLS
const client = http2Connect('https://internal.example.com', {
  cert: './client.pem', key: './client.key', ca: './ca.pem'
});
```

Notes:

*   The client certificate and the server verification are independent: with `verifyCert: false` the configured client certificate is still sent.
*   On HTTP/1.1 a per-request `verifyCert` is also accepted and takes precedence over the instance setting (`false` skips verification, `true` forces it); if `rejectUnauthorized` is passed too, `verifyCert` wins.
*   Instance-level `cert` / `key` apply to string URLs and to object URLs such as `{ protocol: 'https:', hostname, ... }`.
*   To trust a private CA, pass `ca`, or set the `NODE_EXTRA_CA_CERTS` environment variable (a Node.js feature, works for both protocols).
*   HTTP/2 certificate settings belong to the connection, because the TLS handshake happens once per connection and every request reuses it. They cannot differ per request: create one client per setting.
*   When the HTTP/2 TLS handshake fails (for example the server certificate is not trusted), requests reject with the real error, such as `UNABLE_TO_VERIFY_LEAF_SIGNATURE`.

---

## ⏱️ Errors & Timeouts

| Situation | HTTP/1.1 | HTTP/2 |
| :--- | :--- | :--- |
| `4xx` / `5xx` response | Resolves, `ok` is `false` | Same |
| Connection failed (refused, DNS, TLS...) | Rejects (`ECONNREFUSED`, ...) | Rejects (the code is the real cause, such as `ECONNREFUSED` or `UNABLE_TO_VERIFY_LEAF_SIGNATURE`) |
| Timeout (whether or not the headers arrived) | Resolves with `{ ok: false, timeout: true, error, status: 0 }`, without the partial data | Same |
| More than 3 redirects | Rejects with `ERR_TOO_MANY_REDIRECTS` | Same |
| Response larger than the limit | Rejects (`Response body too large`, fixed at 100 MB) | Rejects (`Response too large`, `maxBody` option) |
| Request carries `sseCallback` | See [SSE error handling](#error-handling) | Same |

The default timeout is **35 seconds** for both protocols. It counts time without any data, not the total time, so a long response that keeps receiving data does not time out. `timeout: 0` disables it on both protocols (on HTTP/2 both the client option and the per-request option).

---

## 📡 SSE Streaming & SSEParser

### Receiving a stream: `sseCallback`

Pass `sseCallback` and the response body is delivered chunk by chunk instead of being buffered. It works the same on HTTP/1.1 and HTTP/2:

```javascript
// HTTP/1.1
await hcli.get('https://api.example.com/stream', {
  encoding: 'utf8',
  sseCallback: (chunk, info) => {
    if (chunk === null) return;     // null: the stream ended normally
    console.log(chunk);             // info = { headers, status }
  }
});

// HTTP/2
await client.get({ path: '/stream', encoding: 'utf8', sseCallback: (chunk, info) => { /* ... */ } });
```

| Option | Type | Description |
| :--- | :--- | :--- |
| `sseCallback` | Function | `(chunk, info)`: called for every piece of data, and once with `chunk === null` when the stream ends **normally**. |
| `sse` | Boolean | A response is treated as a stream when `Content-Type` contains `text/event-stream`. Set `sse: true` to also accept `text/plain` (for servers that do not send the right type). |
| `encoding` | String | **Local decoding only, it is never sent to the server.** Not set: `chunk` is a `Buffer`. Set (for example `'utf8'`): `chunk` is a `string`, and a multi-byte character that was cut in half by the network is held back until the rest arrives. |

*   If the response is not a stream (for example a `4xx` JSON error), the request behaves as usual and you read the body with `res.json()` / `res.text()`.
*   When the stream was consumed by `sseCallback`, the returned `res` has `status`, `headers` and `ok`; its `text()` / `json()` are empty.
*   For ordinary responses `res.data` is always a `Buffer`; `encoding` only sets the default for `res.text()` / `res.json()`.
*   **Chunks are not events.** The network may cut a chunk anywhere: in the middle of a UTF-8 character, a line or an event, and one chunk may hold several events. `encoding` fixes the character problem only. Use `SSEParser` below, or your own buffering, to get complete events.

### Error handling

For requests that carry `sseCallback`, both protocols behave the same:

| Situation | Result |
| :--- | :--- |
| Stream ends normally | Resolves; `sseCallback` receives `null` last. |
| Connection reset or dropped while streaming | **Rejects** (`ECONNRESET` on HTTP/1.1, `ERR_HTTP2_STREAM_ERROR` on HTTP/2); `sseCallback` does **not** receive `null`. |
| Timeout (also before the response starts) | **Rejects** with an error that has `code === 'ETIMEDOUT'` and `timeout === true`; `sseCallback` does not receive `null`. |
| Connection failed | Rejects. |

The default timeout is 35 seconds without any data. If your server can stay silent longer (for example a model that thinks for a while), send periodic comment lines (`: ping`) from the server or raise `timeout`.

```javascript
try {
  await hcli.post(url, { body, encoding: 'utf8', sseCallback: (chunk) => sse.write(chunk) });
} catch (err) {
  if (err.timeout) console.error('stream timed out');
  else console.error('stream failed:', err.code);
  sse.reset();                         // clear the half-parsed state before reusing the parser
}
```

### Parsing events: `SSEParser`

`SSEParser` is an optional helper that follows the [WHATWG EventSource parsing rules](https://html.spec.whatwg.org/multipage/server-sent-events.html#parsing-an-event-stream). Every instance keeps its own state, so **use one instance per stream**. It does not depend on the HTTP client: you decide how to call it inside `sseCallback`.

```javascript
const { hcli, SSEParser } = require('gohttp');

const sse = new SSEParser({ json: true });

sse.on('message', (e) => console.log(e.content));                 // events without an "event:" field
sse.on('token',   (e) => process.stdout.write(e.content.text));   // events with "event: token"
sse.on('error',   (e) => console.error('server says:', e.content)); // a server event named "error" is fine
sse.onError((err, evt) => console.error('parser error:', err.message));
sse.onEnd(() => console.log('\ndone'));

await hcli.post('https://api.example.com/chat', {
  body: { prompt: 'hello' },
  sseCallback: (chunk) => sse.write(chunk)   // Buffer, string, or null (end) are all accepted
});
```

If you do not need handlers, use the return value:

```javascript
let text = '';
await hcli.get(url, {
  sseCallback: (chunk) => {
    for (const e of sse.write(chunk)) text += e.content;   // write() returns the events completed by this chunk
  }
});
```

On HTTP/2 it is used the same way:

```javascript
await client.post({ path: '/chat', body: { prompt: 'hello' }, sseCallback: (chunk) => sse.write(chunk) });
```

**The message object**

| Field | Description |
| :--- | :--- |
| `event` | Event type. `'message'` when the event has no `event:` field (`event: message` is the same thing). |
| `content` | The `data:` text; several `data:` lines are joined with `\n`. With `json: true` it is the `JSON.parse` result. |
| `id` | The latest `id:` value seen on the stream (`lastEventId`). It carries over to later events. |
| `retry` | Reconnection delay in ms if this event declared `retry:`, otherwise `undefined`. |
| `raw` | The field lines of this event block as received, joined with `\n` (comment lines are not included). |
| `error` | Only present when `json: true` parsing failed (`content` then stays the original string). |

**Constructor options**

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `json` | Boolean | `false` | `JSON.parse` every `content`. On failure the event is still delivered with the original string, `event.error` is set and the `onError` handlers run; nothing is thrown. Streams that end with a non-JSON marker such as `[DONE]` are better handled with `json: false` and your own `JSON.parse`. |

**Methods**

| Method | Description |
| :--- | :--- |
| `write(chunk)` | Feed a `Buffer` / `Uint8Array` / `string`. Returns the array of events completed by this chunk (empty if none). `write(null)` is the same as `end()`. Keep the input type the same within one instance. |
| `end()` | End the stream: flush buffers, call the `onEnd` handlers and return the flushed events. The instance can then parse the next stream; `lastEventId` and `retry` are kept. |
| `reset()` | Clear everything, including `lastEventId` and `retry`. Handlers are kept. |
| `on(name, fn)` / `once(name, fn)` | Handle events of type `name`: `fn(event)`. `name` can be **any string**, including `error`, `end` and `message`: server events and the parser's own `onError` / `onEnd` never mix. |
| `off(name, fn)` | Remove one handler. `off(name)` removes all handlers of that type; `off()` removes every handler, including `onAny` / `onError` / `onEnd`. |
| `onAny(fn)` | Handle every event whatever its type; called after the type-specific handlers. |
| `onError(fn)` | `fn(err, evt)`: JSON parse failures and exceptions thrown by your handlers. |
| `onEnd(fn)` | Called when the stream ends. |

Properties: `lastEventId` (string) and `retry` (number or `null`, the latest value sent by the server).

**Good to know**

*   Line breaks may be `\n`, `\r\n` or `\r`, also when split across chunks. A `\r` at the very end of a chunk is held until the next chunk (it may be the first half of `\r\n`) or `end()`.
*   Comment lines (`: ping`) are ignored. An event without any `data:` line is not delivered.
*   A leading BOM is ignored.
*   As the specification requires, the last event is dropped by `end()` if it was not terminated by a blank line.
*   If a handler throws and no `onError` handler is registered, the current chunk is still fully processed and the exception is then re-thrown from `write()`. With an `onError` handler it is passed there and parsing continues.

---

## 🛠️ CLI Tools

After `npm i gohttp` run them with `npx httpcmd`, `npx httpbench` and `npx httpab` (or install globally with `npm i -g gohttp`). All three share these options:

| Option | Description |
| :--- | :--- |
| `-u, --url <url>` | Target URL (required). `http://` and `https://` both work with HTTP/2. |
| `-t, --type <h1\|h2>` | Protocol, default `h1`. |
| `-m, --method <verb>` | HTTP method, default `GET`. |
| `-d, --data <data>` | Request body. Valid JSON is sent as JSON (`content-type` set automatically), anything else as a plain string. |
| `-f, --file <path>` | Upload a file (the method becomes `POST`). |
| `-up, --upname <name>` | Form field name for `-f`, default `file`. |
| `-H, --header <k:v>` | Extra request header; repeat for several. |
| `-i, --ignore-cv` | Ignore certificate verification errors. |
| `-c, --conc <num>` | Concurrency. |
| `-n, --num <num>` | Total number of requests. |
| `-p, --proc <num>` | Number of worker processes (`httpbench`, `httpab`; default: CPU cores). |
| `-v, --verbose` | Print response details (`httpcmd`, `httpbench`). |
| `-h, --help` | Show help (`httpcmd`, `httpbench`). |

`httpab` accepts the short options only.

### 1. `httpcmd` - Request debugger

Sends one request and prints status, time, size and headers. The body is printed with `-v`, and always when the request failed. With `-c` or `-n` greater than 1 it runs a single-process load test with latency statistics.

```bash
# One request, show the body
npx httpcmd -u https://www.example.com -v

# HTTP/2 + JSON POST
npx httpcmd -u https://nghttp2.org/httpbin/post -t h2 -m POST -d '{"val":1}' -v

# Upload a file with a custom header
npx httpcmd -u http://localhost:3000/upload -f ./test.jpg -H 'X-Token: abc'

# Load test: 20 concurrent, 500 requests, in one process
npx httpcmd -u http://127.0.0.1:8080/api -c 20 -n 500
```

```text
[Result]
Duration:    0.16 sec
Requests:    500 (Success: 500, Fail: 0)
QPS:         3148.80 req/sec
Latency:     min=1.70ms, max=22.65ms, avg=6.07ms
```

### 2. `httpbench` - Multi-process load test

One request when `-n` is 1 or omitted (add `-v` for headers and body); with `-n` greater than 1 it starts `-p` worker processes (default: all CPU cores), each running `-c` concurrent requests, and prints a summary. The average latency in the report is an estimate.

```bash
# 2 processes x 10 concurrent requests, 1000 requests in total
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

### 3. `httpab` - Lightweight multi-process load test

Always a load test, with the least output overhead, for server capacity tests. `-n` defaults to 100, `-p` to the number of CPU cores. Short options only.

```bash
# 8 processes x 100 concurrent requests, 100000 requests in total
npx httpab -u http://127.0.0.1:8080 -p 8 -c 100 -n 100000

# HTTP/2: every process opens its own session
npx httpab -u https://127.0.0.1:8443 -t h2 -p 8 -c 200 -n 500000
```

```text
=== Benchmark Result ===
Time:    0.225 s
QPS:     4444.33
Success: 1000
Fail:    0
```

> The load tools only count a request as successful when `ok` is true (status 200-299). `httpbench`, `httpab` and the load mode of `httpcmd` do not follow redirects (`redirect: 'manual'`), so one measured request is one real request and a `3xx` counts as a failure; a single request with `httpcmd` follows them.

---

## 📝 License

MIT
