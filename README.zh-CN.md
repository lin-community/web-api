# web-api

[English](README.md) | **简体中文**

纯 Lin 实现的浏览器 Web API 命令协议与 JavaScript / WebAssembly 宿主桥接，涵盖 **DOM**、**Canvas 2D**、**Fetch**、**WebAudio**、**Web Storage** 与 **Timers / `requestAnimationFrame`**。

- **100% 纯 Lin（`[pure]`）** — 零外部依赖，零 `std.ffi` / `@Extern` / `@Link`。
- **跨目标就绪** — 在原生平台、`--target wasm32-wasi`、`--target wasm32-none` 与 `--target js` 上均一致编译并通过单元测试。
- **确定性无头测试** — 内置内存态 `MockDomHost`，支持属性/样式/对象属性存储、事件冒泡与 HTML 快照渲染。
- **浏览器 ES 模块运行时** — 提供 `js/lin_web_api.mjs`，可直接在浏览器中执行 DOM、Canvas 2D、Fetch、WebAudio、Storage 与 Timer 命令批次。
- **DOM 危险汇点加固** — JS DOM 宿主会拒绝 `innerHTML`、`outerHTML`、`srcdoc`、`__proto__` / `constructor` / `prototype`（原型污染）、所有 `on*` 事件处理属性，以及 `href`、`src`、`action`、`formAction`、`xlink:href` 和 `data` 上的 `javascript:` / `vbscript:` / `data:text/html` / `data:application/xhtml+xml` / `data:image/svg+xml` URL。

## 安装

请通过 `lin add lin-community/web-api` 将 `web-api` 添加到 `lin.toml`：

```toml
[dependencies]
web-api = "*"
```

## 模块与功能

### 1. DOM（`DomDocument`、`DomCommand`、`ElementId`、`MockDomHost`）

```lin
import web_api

var doc = web_api.DomDocument.New()
let root = doc.Root()
let btn = doc.CreateElement("button")
doc.SetAttr(btn, "class", "primary")
doc.SetStyle(btn, "padding", "8px 16px")
doc.SetText(btn, "Click me")
let clickId = doc.AddEventListener(btn, "click")
doc.AppendChild(root, btn)

// 发送至 js/lin_web_api.mjs，或在测试中通过 MockDomHost 确定性执行：
let domJson = doc.DrainJson()
```

支持的 `DomCommand` 操作：
`CreateElement`、`CreateText`、`SetAttr`、`RemoveAttr`、`SetStyle`、`SetText`、`AppendChild`、`RemoveChild`、`ReplaceChild`、`AddEventListener`、`RemoveEventListener`、`SetProperty`。

### 2. Canvas 2D（`Canvas2D`、`CanvasCommand`）

```lin
var canvas = web_api.Canvas2D.New("stage", 640, 480)
canvas.ClearRect(0.0, 0.0, 640.0, 480.0)
canvas.SetFillStyle("#1e90ff")
canvas.FillRect(16.0, 16.0, 120.0, 80.0)
canvas.BeginPath()
canvas.Arc(240.0, 120.0, 40.0, 0.0, 6.2831853, false)
canvas.Fill()
let frameJson = canvas.DrainJson() // 或 canvas.EncodeBinary()
```

支持的 `CanvasCommand` 操作：
`ClearRect`、`FillRect`、`StrokeRect`、`BeginPath`、`ClosePath`、`MoveTo`、`LineTo`、`Arc`、`Fill`、`Stroke`、`FillText`、`SetFillStyle`、`SetStrokeStyle`、`SetLineWidth`、`SetFont`、`Save`、`Restore`、`Translate`、`Rotate`、`Scale`、`PutImageData`。

### 3. Fetch（`FetchRequest`、`FetchResponse`、`HttpMethod`、`CredentialsMode`）

```lin
let req = web_api.FetchRequest.PostJson("https://api.example.com/items", "{\"ok\":true}")
	.WithHeader("Authorization", "Bearer token")
	.WithCredentials(.Include)
	.WithTimeoutMs(5000)

let reqJson = req.EncodeJson()   // 在 JS 中传给 executeLinFetch(reqJson)
let reqBin = req.EncodeBinary()  // 或供 WASM 线性内存使用的二进制帧
```

`executeLinFetch` 在网络、DNS、超时或请求中止时绝不会 reject，而是 resolve 为兼容 `FetchResponse` 的 JSON 错误载荷：
`{ "status": 0, "statusText": "", "ok": false, "headers": [], "bodyBase64": "", "error": "<message>" }`。

JSON 线协议解析拒绝超出有符号 64 位范围的整数（含 `I64_MIN`/`I64_MAX` 边界）；非有限浮点值（`NaN` / `±Infinity`）按 RFC 8259 / `JSON.stringify` 规范序列化为 `null`，而非输出非法 JSON token。JSON 容器（数组/对象）嵌套深度限制为 64 层；更深的载荷将返回结构化 `WebApiError`（`.LimitExceeded`）以避免解析器栈溢出。所有可能失败的公开 API（`Base64DecodeBytes`、`HttpMethod.Parse`、`CredentialsMode.Parse`、`FetchRequest.DecodeJson`/`DecodeBinary`、`FetchResponse.DecodeJson`/`DecodeBinary`、`PcmBuffer.FromInt16LeBytes` 与 `MockDomHost.Apply*`）均返回 `T ! WebApiError`（`WebApiErrorKind`：`InvalidInput`、`Parse`、`LimitExceeded`、`NotFound`、`Protocol`，实现 `Eq, ToString`）。

### 4. WebAudio（`AudioGraph`、`OscillatorType`、`BiquadFilterType`、`PcmBuffer`）

```lin
var audio = web_api.AudioGraph.New(48000)
let osc = audio.CreateOscillator(.Sawtooth, 440.0)
let filter = audio.CreateBiquadFilter(.Lowpass, 1200.0, 1.5, 0.0)
let gain = audio.CreateGain(0.25)
audio.Connect(osc, filter)
audio.Connect(filter, gain)
audio.Connect(gain, audio.Destination())
audio.Resume()
audio.Start(osc, 0.0)
audio.Stop(osc, 0.5)
let audioJson = audio.DrainJson()
```

同时包含纯 Lin 的 `PcmBuffer` 辅助函数：`GenerateWave`、`Mix`、`ApplyGain`、`PeakAmplitude`、`Rms`、`ToInt16LeBytes` 与 `FromInt16LeBytes`。

### 5. Web Storage 与 Timers（`WebStorage`、`TimerScheduler`、`EncodeHostBatchJson`）

通过 `EncodeHostBatchJson(...)` 将 DOM、Canvas 2D、WebAudio、`localStorage`/`sessionStorage` 以及 `setTimeout`/`setInterval`/`requestAnimationFrame` 命令打包为每帧单个 JSON 批次。

## 浏览器接入示例

### 方式 A：`--target js`（ES 模块）

使用 `lin build --target js -o dist/app.mjs` 编译你的 Lin 应用：

```js
import * as app from './dist/app.mjs'
import { LinWebHost, executeLinFetch } from './js/lin_web_api.mjs'

const host = new LinWebHost(document.getElementById('app'), {
  onDomEvent(listenerId, eventType, payload) {
    const batchJson = app.OnDomEvent(listenerId, eventType, payload)
    host.applyBatchJson(batchJson)
  },
  onFrame(frameId, timestamp) {
    const batchJson = app.OnFrame(frameId, timestamp)
    host.applyBatchJson(batchJson)
  },
})

// 初始渲染
host.applyBatchJson(app.Mount())

// Fetch 桥接示例
const respJson = await executeLinFetch(app.BuildApiRequest())
host.applyBatchJson(app.OnApiResponse(respJson))
```

### 方式 B：`--target wasm32-none`（WebAssembly）

使用 `lin build --target wasm32-none -o dist/app.wasm` 编译你的 Lin 内核：

```js
import { LinWebHost } from './js/lin_web_api.mjs'

const { instance } = await WebAssembly.instantiateStreaming(fetch('./dist/app.wasm'))
const exports = instance.exports
const decoder = new TextDecoder()

function readUtf8(ptr, len) {
  return decoder.decode(new Uint8Array(exports.memory.buffer, ptr, len))
}

const host = new LinWebHost(document.getElementById('app'), {
  onDomEvent(listenerId) {
    const len = exports.OnClick(listenerId)
    const ptr = exports.OutputPtr()
    host.applyBatchJson(readUtf8(ptr, len))
  },
})

const len = exports.Init()
host.applyBatchJson(readUtf8(exports.OutputPtr(), len))
```

## 许可证

Apache-2.0 — 详见 [LICENSE](LICENSE)。
