> [!WARNING] **Deprecated** — This package has been retired and is no longer maintained. Please migrate to the **`web`** package in `lin-community` instead.

# web-api

Pure-Lin browser Web APIs command protocol and JavaScript / WebAssembly host bridge covering **DOM**, **Canvas 2D**, **Fetch**, **WebAudio**, **Web Storage**, and **Timers / `requestAnimationFrame`**.

- **100% Pure Lin (`[pure]`)** — zero external dependencies, zero `std.ffi` / `@Extern` / `@Link`.
- **Cross-target ready** — compiles and passes unit tests identically on native, `--target wasm32-wasi`, `--target wasm32-none`, and `--target js`.
- **Deterministic headless testing** — includes an in-memory `MockDomHost` with attribute/style/property storage, event bubbling, and HTML snapshot rendering.
- **Browser ES module runtime** — ships `js/lin_web_api.mjs` executing DOM, Canvas 2D, Fetch, WebAudio, Storage, and Timer command batches directly in browsers.
- **DOM sink hardening** — the JS DOM host rejects `innerHTML`, `outerHTML`, `srcdoc`, `__proto__` / `constructor` / `prototype` (prototype pollution), all `on*` event-handler properties/attributes, and `javascript:` / `vbscript:` / `data:text/html` / `data:application/xhtml+xml` / `data:image/svg+xml` URLs on `href`, `src`, `action`, `formAction`, `xlink:href`, and `data`.

## Installation

Add `web-api` to your `lin.toml`:

```toml
[dependencies]
web-api = "0.2.0"
```

## Modules & Features

### 1. DOM (`DomDocument`, `DomCommand`, `ElementId`, `MockDomHost`)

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

// Send to js/lin_web_api.mjs or execute deterministically in tests via MockDomHost:
let domJson = doc.DrainJson()
```

Supported `DomCommand` operations:
`CreateElement`, `CreateText`, `SetAttr`, `RemoveAttr`, `SetStyle`, `SetText`, `AppendChild`, `RemoveChild`, `ReplaceChild`, `AddEventListener`, `RemoveEventListener`, `SetProperty`.

### 2. Canvas 2D (`Canvas2D`, `CanvasCommand`)

```lin
var canvas = web_api.Canvas2D.New("stage", 640, 480)
canvas.ClearRect(0.0, 0.0, 640.0, 480.0)
canvas.SetFillStyle("#1e90ff")
canvas.FillRect(16.0, 16.0, 120.0, 80.0)
canvas.BeginPath()
canvas.Arc(240.0, 120.0, 40.0, 0.0, 6.2831853, false)
canvas.Fill()
let frameJson = canvas.DrainJson() // or canvas.EncodeBinary()
```

Supported `CanvasCommand` operations:
`ClearRect`, `FillRect`, `StrokeRect`, `BeginPath`, `ClosePath`, `MoveTo`, `LineTo`, `Arc`, `Fill`, `Stroke`, `FillText`, `SetFillStyle`, `SetStrokeStyle`, `SetLineWidth`, `SetFont`, `Save`, `Restore`, `Translate`, `Rotate`, `Scale`, `PutImageData`.

### 3. Fetch (`FetchRequest`, `FetchResponse`, `HttpMethod`, `CredentialsMode`)

```lin
let req = web_api.FetchRequest.PostJson("https://api.example.com/items", "{\"ok\":true}")
	.WithHeader("Authorization", "Bearer token")
	.WithCredentials(.Include)
	.WithTimeoutMs(5000)

let reqJson = req.EncodeJson()   // pass to executeLinFetch(reqJson) in JS
let reqBin = req.EncodeBinary()  // or binary frame for WASM linear memory
```

`executeLinFetch` never rejects on network, DNS, timeout, or aborted requests; it resolves to a
`FetchResponse`-compatible JSON error payload:
`{ "status": 0, "statusText": "", "ok": false, "headers": [], "bodyBase64": "", "error": "<message>" }`.

JSON wire parsing rejects integers outside the signed 64-bit range (including `I64_MIN`/`I64_MAX`
boundaries), and non-finite floating-point values (`NaN` / `±Infinity`) serialize as `null` per
RFC 8259 / `JSON.stringify` instead of emitting invalid JSON tokens. JSON container nesting
(arrays/objects) is limited to 64 levels; deeper payloads return a structured `WebApiError` (`.LimitExceeded`) instead of overflowing the parser stack. All fallible public APIs (`Base64DecodeBytes`, `HttpMethod.Parse`, `CredentialsMode.Parse`, `FetchRequest.DecodeJson`/`DecodeBinary`, `FetchResponse.DecodeJson`/`DecodeBinary`, `PcmBuffer.FromInt16LeBytes`, and `MockDomHost.Apply*`) return `T ! WebApiError` (`WebApiErrorKind`: `InvalidInput`, `Parse`, `LimitExceeded`, `NotFound`, `Protocol`; implements `Eq, ToString`).

### 4. WebAudio (`AudioGraph`, `OscillatorType`, `BiquadFilterType`, `PcmBuffer`)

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

Also includes pure-Lin `PcmBuffer` helpers: `GenerateWave`, `Mix`, `ApplyGain`, `PeakAmplitude`, `Rms`, `ToInt16LeBytes`, and `FromInt16LeBytes`.

### 5. Web Storage & Timers (`WebStorage`, `TimerScheduler`, `EncodeHostBatchJson`)

Bundle DOM, Canvas 2D, WebAudio, `localStorage`/`sessionStorage`, and `setTimeout`/`setInterval`/`requestAnimationFrame` commands into a single JSON batch per frame with `EncodeHostBatchJson(...)`.

## Browser Wiring Examples

### Option A: `--target js` (ES Module)

Compile your Lin app with `lin build --target js -o dist/app.mjs`:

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

// Initial render
host.applyBatchJson(app.Mount())

// Fetch bridge example
const respJson = await executeLinFetch(app.BuildApiRequest())
host.applyBatchJson(app.OnApiResponse(respJson))
```

### Option B: `--target wasm32-none` (WebAssembly)

Compile your Lin kernel with `lin build --target wasm32-none -o dist/app.wasm`:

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

## License

Apache-2.0 — see [LICENSE](LICENSE).
