// Pure-ES-module browser host dispatcher for Lin `web-api` command streams.
// Supports DOM, Canvas 2D, Fetch, WebAudio, Web Storage, and Timers/requestAnimationFrame.

// ZD-8c: DOM property / attribute security filters.
// Dangerous properties (HTML sinks and inline event handlers) are rejected case-insensitively.
const BLOCKED_DOM_PROPERTIES = new Set([
  'innerhtml',
  'outerhtml',
  'srcdoc',
  '__proto__',
  'constructor',
  'prototype',
])
const URL_PROPERTY_NAMES = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'xlink:href',
  'data',
])
// Strip ASCII/Unicode control characters and whitespace before checking names and URL schemes.
const CONTROL_OR_WHITESPACE = /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060\ufeff]+/g

function normalizeDomName(name) {
  return String(name ?? '')
    .replace(CONTROL_OR_WHITESPACE, '')
    .toLowerCase()
}

function isDangerousDomName(name) {
  const normalized = normalizeDomName(name)
  return BLOCKED_DOM_PROPERTIES.has(normalized) || normalized.startsWith('on')
}

function isDangerousUrl(value) {
  const normalized = String(value ?? '')
    .replace(CONTROL_OR_WHITESPACE, '')
    .toLowerCase()
  if (normalized.startsWith('javascript:') || normalized.startsWith('vbscript:')) return true
  if (
    normalized.startsWith('data:text/html') ||
    normalized.startsWith('data:application/xhtml+xml') ||
    normalized.startsWith('data:image/svg+xml')
  ) {
    return true
  }
  return false
}

function assertSafeDomProperty(name, value) {
  if (isDangerousDomName(name)) {
    throw new Error(`web-api: blocked dangerous DOM property "${String(name)}"`)
  }
  if (URL_PROPERTY_NAMES.has(normalizeDomName(name)) && isDangerousUrl(value)) {
    throw new Error(`web-api: blocked dangerous URL scheme in property "${String(name)}"`)
  }
}

function base64ToBytes(b64) {
  if (!b64) return new Uint8Array(0)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

function bytesToBase64(bytes) {
  if (!bytes || bytes.length === 0) return ''
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

/**
 * Browser DOM host executing JSON command arrays emitted by `DomDocument.DrainJson()`.
 */
export class LinDomHost {
  constructor(rootElement, onEvent = null) {
    this.root = rootElement
    this.onEvent = onEvent
    this.nodes = new Map([[0, rootElement]])
    this.nodeIds = new Map()
    if (rootElement) this.nodeIds.set(rootElement, 0)
    this.listeners = new Map()
    this.nodeListeners = new Map()
  }

  cleanupSubtree(node, id = undefined) {
    if (!node) return
    const resolvedId = id !== undefined ? id : this.nodeIds.get(node)
    if (node.childNodes && node.childNodes.length > 0) {
      const children = Array.from(node.childNodes)
      for (const child of children) {
        this.cleanupSubtree(child)
      }
    }
    if (resolvedId !== undefined) {
      const perNode = this.nodeListeners.get(resolvedId)
      if (perNode) {
        for (const [key, entry] of perNode) {
          if (node.removeEventListener) {
            node.removeEventListener(entry.event, entry.handler)
          }
          this.listeners.delete(key)
        }
        this.nodeListeners.delete(resolvedId)
      }
      if (resolvedId !== 0) {
        this.nodes.delete(resolvedId)
        this.nodeIds.delete(node)
      }
    }
  }

  applyJson(jsonText) {
    const cmds = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText
    if (!Array.isArray(cmds)) return
    for (const cmd of cmds) {
      this.applyCommand(cmd)
    }
  }

  applyCommand(cmd) {
    switch (cmd.op) {
      case 'createElement': {
        const el = document.createElement(cmd.tag)
        this.nodes.set(cmd.id, el)
        this.nodeIds.set(el, cmd.id)
        break
      }
      case 'createText': {
        const node = document.createTextNode(cmd.text ?? '')
        this.nodes.set(cmd.id, node)
        this.nodeIds.set(node, cmd.id)
        break
      }
      case 'setAttr': {
        const el = this.nodes.get(cmd.id)
        if (!el) break
        assertSafeDomProperty(cmd.name, cmd.value)
        if (el.setAttribute) el.setAttribute(cmd.name, cmd.value)
        break
      }
      case 'removeAttr': {
        const el = this.nodes.get(cmd.id)
        if (el && el.removeAttribute) el.removeAttribute(cmd.name)
        break
      }
      case 'setStyle': {
        const el = this.nodes.get(cmd.id)
        if (el && el.style) el.style.setProperty(cmd.prop, cmd.value)
        break
      }
      case 'setText': {
        const node = this.nodes.get(cmd.id)
        if (node) {
          if (node.nodeType !== 3 && node.childNodes && node.childNodes.length > 0) {
            for (const child of Array.from(node.childNodes)) {
              this.cleanupSubtree(child)
            }
          }
          node.textContent = cmd.text ?? ''
        }
        break
      }
      case 'appendChild': {
        const parent = this.nodes.get(cmd.parent)
        const child = this.nodes.get(cmd.child)
        if (parent && child) parent.appendChild(child)
        break
      }
      case 'removeChild': {
        const parent = this.nodes.get(cmd.parent)
        const child = this.nodes.get(cmd.child)
        if (parent && child && child.parentNode === parent) {
          parent.removeChild(child)
          this.cleanupSubtree(child, cmd.child)
        }
        break
      }
      case 'replaceChild': {
        const parent = this.nodes.get(cmd.parent)
        const oldChild = this.nodes.get(cmd.oldChild)
        const newChild = this.nodes.get(cmd.newChild)
        if (parent && oldChild && newChild && oldChild.parentNode === parent) {
          parent.replaceChild(newChild, oldChild)
          this.cleanupSubtree(oldChild, cmd.oldChild)
        }
        break
      }
      case 'addEventListener': {
        const el = this.nodes.get(cmd.id)
        if (!el || !el.addEventListener) break
        const key = `${cmd.id}:${cmd.event}:${cmd.listenerId}`
        if (this.listeners.has(key)) break
        const handler = (ev) => {
          if (cmd.event === 'submit') ev.preventDefault()
          if (this.onEvent) {
            const payload =
              ev.target && typeof ev.target.value === 'string' ? ev.target.value : ''
            this.onEvent(cmd.listenerId, cmd.event, payload, ev)
          }
        }
        this.listeners.set(key, handler)
        let perNode = this.nodeListeners.get(cmd.id)
        if (!perNode) {
          perNode = new Map()
          this.nodeListeners.set(cmd.id, perNode)
        }
        perNode.set(key, { event: cmd.event, handler })
        el.addEventListener(cmd.event, handler)
        break
      }
      case 'removeEventListener': {
        const el = this.nodes.get(cmd.id)
        const key = `${cmd.id}:${cmd.event}:${cmd.listenerId}`
        const handler = this.listeners.get(key)
        if (el && handler) {
          el.removeEventListener(cmd.event, handler)
          this.listeners.delete(key)
          const perNode = this.nodeListeners.get(cmd.id)
          if (perNode) {
            perNode.delete(key)
            if (perNode.size === 0) this.nodeListeners.delete(cmd.id)
          }
        }
        break
      }
      case 'setProperty': {
        const el = this.nodes.get(cmd.id)
        if (!el) break
        assertSafeDomProperty(cmd.prop, cmd.value)
        if (cmd.prop === 'checked' || cmd.prop === 'disabled') {
          el[cmd.prop] = cmd.value === 'true'
        } else {
          el[cmd.prop] = cmd.value
        }
        break
      }
      default:
        break
    }
  }
}

/**
 * Browser Canvas 2D host executing command envelopes emitted by `Canvas2D.DrainJson()`.
 */
export class LinCanvasHost {
  constructor(canvasMap = new Map()) {
    this.canvases = canvasMap
  }

  register(canvasId, canvasElement) {
    this.canvases.set(canvasId, canvasElement)
  }

  applyJson(jsonText) {
    const env = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText
    if (!env || !Array.isArray(env.commands)) return
    const canvas =
      this.canvases.get(env.canvasId) ??
      (typeof document !== 'undefined' ? document.getElementById(env.canvasId) : null)
    if (!canvas) return
    if (env.width > 0 && canvas.width !== env.width) canvas.width = env.width
    if (env.height > 0 && canvas.height !== env.height) canvas.height = env.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    for (const cmd of env.commands) {
      this.applyCommand(ctx, cmd)
    }
  }

  applyCommand(ctx, cmd) {
    switch (cmd.op) {
      case 'clearRect':
        ctx.clearRect(cmd.x, cmd.y, cmd.w, cmd.h)
        break
      case 'fillRect':
        ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h)
        break
      case 'strokeRect':
        ctx.strokeRect(cmd.x, cmd.y, cmd.w, cmd.h)
        break
      case 'beginPath':
        ctx.beginPath()
        break
      case 'closePath':
        ctx.closePath()
        break
      case 'moveTo':
        ctx.moveTo(cmd.x, cmd.y)
        break
      case 'lineTo':
        ctx.lineTo(cmd.x, cmd.y)
        break
      case 'arc':
        ctx.arc(cmd.x, cmd.y, cmd.r, cmd.start, cmd.end, !!cmd.ccw)
        break
      case 'fill':
        ctx.fill()
        break
      case 'stroke':
        ctx.stroke()
        break
      case 'fillText':
        ctx.fillText(cmd.text ?? '', cmd.x, cmd.y)
        break
      case 'fillStyle':
        ctx.fillStyle = cmd.value
        break
      case 'strokeStyle':
        ctx.strokeStyle = cmd.value
        break
      case 'lineWidth':
        ctx.lineWidth = cmd.value
        break
      case 'font':
        ctx.font = cmd.value
        break
      case 'save':
        ctx.save()
        break
      case 'restore':
        ctx.restore()
        break
      case 'translate':
        ctx.translate(cmd.x, cmd.y)
        break
      case 'rotate':
        ctx.rotate(cmd.angle)
        break
      case 'scale':
        ctx.scale(cmd.x, cmd.y)
        break
      case 'putImageData': {
        const rgba = new Uint8ClampedArray(base64ToBytes(cmd.rgbaBase64))
        const img = new ImageData(rgba, cmd.width, cmd.height)
        ctx.putImageData(img, cmd.x, cmd.y)
        break
      }
      default:
        break
    }
  }
}

/**
 * Executes a Lin `FetchRequest.EncodeJson()` payload using browser `fetch()` and returns
 * a JSON string compatible with `FetchResponse.DecodeJson()`.
 *
 * Network/DNS/abort failures never reject: they resolve to a structured error payload
 * `{ status: 0, statusText: '', ok: false, headers: [], bodyBase64: '', error: <message> }`.
 */
export async function executeLinFetch(requestJson) {
  const req = typeof requestJson === 'string' ? JSON.parse(requestJson) : requestJson
  const headers = new Headers()
  if (Array.isArray(req.headers)) {
    for (const h of req.headers) {
      if (h && h.name) headers.append(h.name, h.value ?? '')
    }
  }
  const init = {
    method: req.method || 'GET',
    headers,
    credentials: req.credentials || 'same-origin',
  }
  const bodyBytes = base64ToBytes(req.bodyBase64)
  if (bodyBytes.length > 0 && init.method !== 'GET' && init.method !== 'HEAD') {
    init.body = bodyBytes
  }
  let controller = null
  let timer = null
  if (req.timeoutMs > 0 && typeof AbortController !== 'undefined') {
    controller = new AbortController()
    init.signal = controller.signal
    timer = setTimeout(() => controller.abort(), req.timeoutMs)
  }
  try {
    try {
      const res = await fetch(req.url, init)
      const buf = new Uint8Array(await res.arrayBuffer())
      const outHeaders = []
      res.headers.forEach((value, name) => {
        outHeaders.push({ name, value })
      })
      return JSON.stringify({
        status: res.status,
        statusText: res.statusText || '',
        ok: res.ok,
        headers: outHeaders,
        bodyBase64: bytesToBase64(buf),
      })
    } catch (err) {
      const message =
        err && typeof err.message === 'string' && err.message.length > 0
          ? err.message
          : String(err)
      return JSON.stringify({
        status: 0,
        statusText: '',
        ok: false,
        headers: [],
        bodyBase64: '',
        error: message,
      })
    }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * Browser WebAudio host executing command envelopes emitted by `AudioGraph.DrainJson()`.
 */
export class LinAudioHost {
  constructor() {
    this.ctx = null
    this.nodes = new Map()
  }

  ensureContext(sampleRate) {
    if (!this.ctx) {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext
      if (!AudioCtx) throw new Error('WebAudio API not available in this environment')
      this.ctx = sampleRate > 0 ? new AudioCtx({ sampleRate }) : new AudioCtx()
      this.nodes.set(0, this.ctx.destination)
    }
    return this.ctx
  }

  applyJson(jsonText) {
    const env = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText
    if (!env || !Array.isArray(env.commands)) return
    const ctx = this.ensureContext(env.sampleRate || 0)
    for (const cmd of env.commands) {
      this.applyCommand(ctx, cmd)
    }
  }

  applyCommand(ctx, cmd) {
    switch (cmd.op) {
      case 'createOscillator': {
        const osc = ctx.createOscillator()
        osc.type = cmd.type || 'sine'
        osc.frequency.value = cmd.frequency ?? 440
        this.nodes.set(cmd.id, osc)
        break
      }
      case 'createGain': {
        const gain = ctx.createGain()
        gain.gain.value = cmd.gain ?? 1
        this.nodes.set(cmd.id, gain)
        break
      }
      case 'createBiquadFilter': {
        const filter = ctx.createBiquadFilter()
        filter.type = cmd.type || 'lowpass'
        filter.frequency.value = cmd.frequency ?? 1000
        filter.Q.value = cmd.q ?? 1
        filter.gain.value = cmd.gain ?? 0
        this.nodes.set(cmd.id, filter)
        break
      }
      case 'connect': {
        const from = this.nodes.get(cmd.from)
        const to = this.nodes.get(cmd.to)
        if (from && to) from.connect(to)
        break
      }
      case 'disconnect': {
        const from = this.nodes.get(cmd.from)
        const to = this.nodes.get(cmd.to)
        if (from && to) from.disconnect(to)
        break
      }
      case 'setParam': {
        const node = this.nodes.get(cmd.id)
        if (node && node[cmd.param]) {
          const t = cmd.atTime > 0 ? cmd.atTime : ctx.currentTime
          node[cmd.param].setValueAtTime(cmd.value, t)
        }
        break
      }
      case 'start': {
        const node = this.nodes.get(cmd.id)
        if (node && node.start) node.start(cmd.when ?? 0)
        break
      }
      case 'stop': {
        const node = this.nodes.get(cmd.id)
        if (node && node.stop) node.stop(cmd.when ?? 0)
        break
      }
      case 'resume':
        if (ctx.state === 'suspended') ctx.resume()
        break
      case 'suspend':
        if (ctx.state === 'running') ctx.suspend()
        break
      default:
        break
    }
  }
}

/**
 * Unified browser runtime host handling DOM, Canvas2D, Audio, Storage, and Timers/rAF.
 */
export class LinWebHost {
  constructor(rootElement, callbacks = {}) {
    this.dom = new LinDomHost(rootElement, callbacks.onDomEvent || null)
    this.canvas = new LinCanvasHost()
    this.audio = new LinAudioHost()
    this.onTimer = callbacks.onTimer || null
    this.onFrame = callbacks.onFrame || null
    this.timeouts = new Map()
    this.intervals = new Map()
    this.frames = new Map()
  }

  applyBatchJson(jsonText) {
    const batch = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText
    if (!batch) return
    if (Array.isArray(batch.dom)) this.dom.applyJson(batch.dom)
    if (batch.canvas) this.canvas.applyJson(batch.canvas)
    if (batch.audio) this.audio.applyJson(batch.audio)
    if (Array.isArray(batch.storage)) this.applyStorage(batch.storage)
    if (Array.isArray(batch.timers)) this.applyTimers(batch.timers)
  }

  applyStorage(cmds) {
    for (const cmd of cmds) {
      const store = cmd.area === 'session' ? globalThis.sessionStorage : globalThis.localStorage
      if (!store) continue
      if (cmd.op === 'setItem') store.setItem(cmd.key, cmd.value)
      else if (cmd.op === 'removeItem') store.removeItem(cmd.key)
      else if (cmd.op === 'clear') store.clear()
    }
  }

  applyTimers(cmds) {
    for (const cmd of cmds) {
      switch (cmd.op) {
        case 'setTimeout': {
          const handle = setTimeout(() => {
            this.timeouts.delete(cmd.id)
            if (this.onTimer) this.onTimer(cmd.id, 'timeout')
          }, cmd.delayMs)
          this.timeouts.set(cmd.id, handle)
          break
        }
        case 'clearTimeout': {
          const handle = this.timeouts.get(cmd.id)
          if (handle !== undefined) {
            clearTimeout(handle)
            this.timeouts.delete(cmd.id)
          }
          break
        }
        case 'setInterval': {
          const handle = setInterval(() => {
            if (this.onTimer) this.onTimer(cmd.id, 'interval')
          }, cmd.intervalMs)
          this.intervals.set(cmd.id, handle)
          break
        }
        case 'clearInterval': {
          const handle = this.intervals.get(cmd.id)
          if (handle !== undefined) {
            clearInterval(handle)
            this.intervals.delete(cmd.id)
          }
          break
        }
        case 'requestAnimationFrame': {
          const raf = globalThis.requestAnimationFrame || ((cb) => setTimeout(() => cb(Date.now()), 16))
          const handle = raf((ts) => {
            this.frames.delete(cmd.id)
            if (this.onFrame) this.onFrame(cmd.id, ts)
          })
          this.frames.set(cmd.id, handle)
          break
        }
        case 'cancelAnimationFrame': {
          const handle = this.frames.get(cmd.id)
          if (handle !== undefined) {
            const cancel = globalThis.cancelAnimationFrame || clearTimeout
            cancel(handle)
            this.frames.delete(cmd.id)
          }
          break
        }
        default:
          break
      }
    }
  }

  fetch(requestJson) {
    return executeLinFetch(requestJson)
  }
}
