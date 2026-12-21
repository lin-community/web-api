import test from 'node:test'
import assert from 'node:assert/strict'
import { LinDomHost } from './lin_web_api.mjs'

class FakeNode {
  constructor(tag, isText = false) {
    this.tag = tag
    this.nodeType = isText ? 3 : 1
    this.parentNode = null
    this.childNodes = []
    this._text = ''
    this.listeners = new Map()
    this.attributes = new Map()
  }

  setAttribute(name, value) {
    this.attributes.set(String(name), String(value))
  }

  get textContent() {
    return this._text
  }

  set textContent(v) {
    this._text = String(v)
    if (this.nodeType !== 3) {
      for (const child of this.childNodes) {
        child.parentNode = null
      }
      this.childNodes = []
    }
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  removeChild(child) {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  replaceChild(newChild, oldChild) {
    const idx = this.childNodes.indexOf(oldChild)
    if (idx >= 0) {
      if (newChild.parentNode) newChild.parentNode.removeChild(newChild)
      this.childNodes[idx] = newChild
      newChild.parentNode = this
      oldChild.parentNode = null
    }
    return oldChild
  }

  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, new Set())
    this.listeners.get(ev).add(fn)
  }

  removeEventListener(ev, fn) {
    const set = this.listeners.get(ev)
    if (set) set.delete(fn)
  }
}

test('LinDomHost cleans up nodes and listeners on removeChild, replaceChild, and setText', () => {
  const prevDoc = globalThis.document
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag, false),
    createTextNode: (text) => {
      const n = new FakeNode('#text', true)
      n.textContent = text
      return n
    },
  }
  try {
    const root = new FakeNode('div', false)
    const host = new LinDomHost(root)

    // Build root -> container(1) -> button(2) -> text(3)
    host.applyJson([
      { op: 'createElement', id: 1, tag: 'div' },
      { op: 'createElement', id: 2, tag: 'button' },
      { op: 'createText', id: 3, text: 'Click' },
      { op: 'addEventListener', id: 1, event: 'click', listenerId: 10 },
      { op: 'addEventListener', id: 2, event: 'click', listenerId: 11 },
      { op: 'appendChild', parent: 2, child: 3 },
      { op: 'appendChild', parent: 1, child: 2 },
      { op: 'appendChild', parent: 0, child: 1 },
    ])

    assert.equal(host.nodes.size, 4)
    assert.equal(host.listeners.size, 2)
    assert.equal(host.nodeListeners.size, 2)

    const containerEl = host.nodes.get(1)
    const buttonEl = host.nodes.get(2)
    assert.equal(containerEl.listeners.get('click').size, 1)
    assert.equal(buttonEl.listeners.get('click').size, 1)

    // removeChild on container(1) must recursively clean up 1, 2, 3 and both listeners
    host.applyJson([{ op: 'removeChild', parent: 0, child: 1 }])

    assert.equal(host.nodes.size, 1)
    assert.equal(host.nodes.has(0), true)
    assert.equal(host.nodes.has(1), false)
    assert.equal(host.nodes.has(2), false)
    assert.equal(host.nodes.has(3), false)
    assert.equal(host.listeners.size, 0)
    assert.equal(host.nodeListeners.size, 0)
    assert.equal(containerEl.listeners.get('click').size, 0)
    assert.equal(buttonEl.listeners.get('click').size, 0)

    // replaceChild must clean up oldChild subtree and its listeners
    host.applyJson([
      { op: 'createElement', id: 4, tag: 'section' },
      { op: 'createElement', id: 5, tag: 'span' },
      { op: 'addEventListener', id: 5, event: 'mouseover', listenerId: 20 },
      { op: 'appendChild', parent: 4, child: 5 },
      { op: 'appendChild', parent: 0, child: 4 },
      { op: 'createElement', id: 6, tag: 'article' },
      { op: 'replaceChild', parent: 0, oldChild: 4, newChild: 6 },
    ])

    assert.equal(host.nodes.has(4), false)
    assert.equal(host.nodes.has(5), false)
    assert.equal(host.nodes.has(6), true)
    assert.equal(host.listeners.size, 0)

    // setText on element(6) must clean up any child subtrees inside it
    host.applyJson([
      { op: 'createElement', id: 7, tag: 'b' },
      { op: 'addEventListener', id: 7, event: 'click', listenerId: 30 },
      { op: 'appendChild', parent: 6, child: 7 },
      { op: 'setText', id: 6, text: 'plain' },
    ])

    assert.equal(host.nodes.has(7), false)
    assert.equal(host.listeners.size, 0)
    assert.equal(host.nodes.get(6).textContent, 'plain')
  } finally {
    globalThis.document = prevDoc
  }
})

import { executeLinFetch } from './lin_web_api.mjs'

test('executeLinFetch converts rejected fetch into structured error payload', async () => {
  const prevFetch = globalThis.fetch
  globalThis.fetch = async () => {
    throw new Error('network down: DNS lookup failed')
  }
  try {
    const requestJson = JSON.stringify({
      url: 'https://unreachable.example/api',
      method: 'GET',
      headers: [],
      bodyBase64: '',
      credentials: 'same-origin',
      timeoutMs: 0,
    })
    const out = await executeLinFetch(requestJson)
    assert.equal(typeof out, 'string')
    const parsed = JSON.parse(out)
    assert.equal(parsed.status, 0)
    assert.equal(parsed.ok, false)
    assert.equal(parsed.statusText, '')
    assert.deepEqual(parsed.headers, [])
    assert.equal(parsed.bodyBase64, '')
    assert.match(parsed.error, /network down: DNS lookup failed/)
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('executeLinFetch preserves successful response shape', async () => {
  const prevFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    status: 200,
    statusText: 'OK',
    ok: true,
    headers: new Headers({ 'content-type': 'text/plain' }),
    arrayBuffer: async () => new TextEncoder().encode('pong').buffer,
  })
  try {
    const requestJson = JSON.stringify({
      url: 'https://example.test/ping',
      method: 'GET',
      headers: [],
      bodyBase64: '',
      credentials: 'same-origin',
      timeoutMs: 0,
    })
    const parsed = JSON.parse(await executeLinFetch(requestJson))
    assert.equal(parsed.status, 200)
    assert.equal(parsed.statusText, 'OK')
    assert.equal(parsed.ok, true)
    assert.equal(parsed.headers[0].name, 'content-type')
    assert.equal(parsed.headers[0].value, 'text/plain')
    assert.equal(parsed.bodyBase64, 'cG9uZw==')
  } finally {
    globalThis.fetch = prevFetch
  }
})


function withFakeDocument(fn) {
  const prevDoc = globalThis.document
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag, false),
    createTextNode: (text) => {
      const n = new FakeNode('#text', true)
      n.textContent = text
      return n
    },
  }
  try {
    return fn()
  } finally {
    globalThis.document = prevDoc
  }
}

test('LinDomHost blocks dangerous DOM properties case-insensitively', () => {
  withFakeDocument(() => {
    const root = new FakeNode('div', false)
    const host = new LinDomHost(root)
    host.applyJson([{ op: 'createElement', id: 1, tag: 'div' }])
    const el = host.nodes.get(1)

    const blockedProps = [
      'innerHTML',
      'outerHTML',
      'srcdoc',
      'onclick',
      'ONCLICK',
      'onLoad',
      'on',
      ' innerHTML ',
      'inner\tHTML',
    ]
    for (const prop of blockedProps) {
      assert.throws(
        () => host.applyJson([{ op: 'setProperty', id: 1, prop, value: '<script>alert(1)</script>' }]),
        /web-api: blocked dangerous DOM property/,
        `expected ${JSON.stringify(prop)} to be blocked`,
      )
      assert.equal(Object.prototype.hasOwnProperty.call(el, prop), false)
    }

    // Safe DOM properties still apply.
    host.applyJson([{ op: 'setProperty', id: 1, prop: 'title', value: 'hello' }])
    assert.equal(el.title, 'hello')
    host.applyJson([{ op: 'setProperty', id: 1, prop: 'disabled', value: 'true' }])
    assert.equal(el.disabled, true)
  })
})

test('LinDomHost blocks dangerous URL schemes on URL properties and attributes', () => {
  withFakeDocument(() => {
    const root = new FakeNode('div', false)
    const host = new LinDomHost(root)
    host.applyJson([
      { op: 'createElement', id: 1, tag: 'a' },
      { op: 'createElement', id: 2, tag: 'img' },
    ])

    const urlProps = ['href', 'src', 'action', 'formAction', 'xlink:href']
    const dangerousUrls = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      '\tjava\nscript:alert(1)',
      'java\tscript:alert(1)',
      '\u0000javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'DATA:TEXT/HTML;base64,PHNjcmlwdD4=',
      ' data : text/html ,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '\u0001vbscript:msgbox(1)',
    ]
    for (const prop of urlProps) {
      for (const url of dangerousUrls) {
        assert.throws(
          () => host.applyJson([{ op: 'setProperty', id: 1, prop, value: url }]),
          /web-api: blocked dangerous URL scheme/,
          `expected ${prop}=${JSON.stringify(url)} to be blocked`,
        )
      }
    }

    // Dangerous attributes are also blocked on setAttr.
    for (const name of ['onclick', 'ONCLICK', 'on', 'srcdoc', 'innerHTML']) {
      assert.throws(
        () => host.applyJson([{ op: 'setAttr', id: 1, name, value: '<script>' }]),
        /web-api: blocked dangerous DOM property/,
      )
    }
    for (const name of ['href', 'src', 'action', 'formAction', 'xlink:href']) {
      assert.throws(
        () => host.applyJson([{ op: 'setAttr', id: 1, name, value: '  javascript:alert(1)' }]),
        /web-api: blocked dangerous URL scheme/,
      )
    }

    // Safe URL schemes, relative paths, fragments and mailto remain allowed.
    const safeUrls = [
      'https://example.test/path?q=1',
      'http://example.test/',
      '/relative/path',
      'relative/path',
      '#fragment',
      'mailto:user@example.test',
      'data:image/png;base64,AAAA',
    ]
    for (const url of safeUrls) {
      host.applyJson([{ op: 'setProperty', id: 1, prop: 'href', value: url }])
      assert.equal(host.nodes.get(1).href, url)
    }
    host.applyJson([{ op: 'setAttr', id: 2, name: 'src', value: '/img/logo.png' }])
    assert.equal(host.nodes.get(2).attributes.get('src'), '/img/logo.png')
  })
})

test('LinDomHost blocks prototype pollution properties on setProperty and setAttr', () => {
  withFakeDocument(() => {
    const root = new FakeNode('div', false)
    const host = new LinDomHost(root)
    host.applyJson([{ op: 'createElement', id: 1, tag: 'div' }])
    const el = host.nodes.get(1)
    const protoBefore = Object.getPrototypeOf(el)

    const blockedNames = [
      '__proto__',
      '__PROTO__',
      ' __proto__ ',
      'constructor',
      'CONSTRUCTOR',
      'proto\ttype',
    ]
    for (const name of blockedNames) {
      assert.throws(
        () => host.applyJson([{ op: 'setProperty', id: 1, prop: name, value: 'polluted' }]),
        /web-api: blocked dangerous DOM property/,
        `expected setProperty ${JSON.stringify(name)} to be blocked`,
      )
      assert.throws(
        () => host.applyJson([{ op: 'setAttr', id: 1, name, value: 'polluted' }]),
        /web-api: blocked dangerous DOM property/,
        `expected setAttr ${JSON.stringify(name)} to be blocked`,
      )
    }

    assert.equal(Object.getPrototypeOf(el), protoBefore)
    assert.equal(Object.prototype.polluted, undefined)
    assert.equal(Object.prototype.hasOwnProperty.call(el, 'constructor'), false)
    assert.equal(el.attributes.has('__proto__'), false)
    assert.equal(el.attributes.has('constructor'), false)
    assert.equal(el.attributes.has('prototype'), false)

    // Safe DOM properties still apply.
    host.applyJson([{ op: 'setProperty', id: 1, prop: 'title', value: 'ok' }])
    assert.equal(el.title, 'ok')
  })
})

test('LinDomHost blocks dangerous URLs on data property and data attribute', () => {
  withFakeDocument(() => {
    const root = new FakeNode('div', false)
    const host = new LinDomHost(root)
    host.applyJson([{ op: 'createElement', id: 1, tag: 'object' }])
    const objectEl = host.nodes.get(1)

    const dangerousUrls = [
      'javascript:alert(1)',
      '  JaVaScRiPt:alert(1)',
      '\u0000javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'DATA:IMAGE/SVG+XML;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
      ' data:image/svg+xml,<svg onload=alert(1)>',
      '\tdata:image/svg+xml,<svg onload=alert(1)>',
    ]
    for (const url of dangerousUrls) {
      assert.throws(
        () => host.applyJson([{ op: 'setProperty', id: 1, prop: 'data', value: url }]),
        /web-api: blocked dangerous URL scheme/,
        `expected data property URL ${JSON.stringify(url)} to be blocked`,
      )
      assert.throws(
        () => host.applyJson([{ op: 'setAttr', id: 1, name: 'data', value: url }]),
        /web-api: blocked dangerous URL scheme/,
        `expected data attribute URL ${JSON.stringify(url)} to be blocked`,
      )
    }

    assert.equal(objectEl.data, undefined)
    assert.equal(objectEl.attributes.has('data'), false)

    const safeDataUrls = [
      'https://example.test/movie.swf',
      '/media/object.svg',
      'data:image/png;base64,AAAA',
      'data:image/gif;base64,AAAA',
    ]
    for (const url of safeDataUrls) {
      host.applyJson([{ op: 'setProperty', id: 1, prop: 'data', value: url }])
      assert.equal(objectEl.data, url)
      host.applyJson([{ op: 'setAttr', id: 1, name: 'data', value: url }])
      assert.equal(objectEl.attributes.get('data'), url)
    }
  })
})

test('LinDomHost blocks data:image/svg+xml on href and src properties and attributes', () => {
  withFakeDocument(() => {
    const root = new FakeNode('div', false)
    const host = new LinDomHost(root)
    host.applyJson([
      { op: 'createElement', id: 1, tag: 'a' },
      { op: 'createElement', id: 2, tag: 'img' },
    ])

    const dangerousSvgUrls = [
      'data:image/svg+xml,<svg onload=alert(1)>',
      'DATA:IMAGE/SVG+XML,<svg onload=alert(1)>',
      'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
      '  data:image/svg+xml,<svg onload=alert(1)>',
      '\u0000data:image/svg+xml,<svg onload=alert(1)>',
      '\tDATA:IMAGE/SVG+XML;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
    ]
    for (const prop of ['href', 'src']) {
      for (const url of dangerousSvgUrls) {
        assert.throws(
          () => host.applyJson([{ op: 'setProperty', id: 1, prop, value: url }]),
          /web-api: blocked dangerous URL scheme/,
          `expected ${prop}=${JSON.stringify(url)} to be blocked`,
        )
      }
    }
    for (const name of ['href', 'src']) {
      for (const url of dangerousSvgUrls) {
        assert.throws(
          () => host.applyJson([{ op: 'setAttr', id: 2, name, value: url }]),
          /web-api: blocked dangerous URL scheme/,
          `expected attr ${name}=${JSON.stringify(url)} to be blocked`,
        )
      }
    }

    assert.equal(host.nodes.get(1).href, undefined)
    assert.equal(host.nodes.get(2).attributes.has('src'), false)

    // Safe URLs remain accepted on href/src.
    for (const url of [
      'https://example.test/image.png',
      '/assets/logo.png',
      '#section',
      'data:image/png;base64,AAAA',
    ]) {
      host.applyJson([{ op: 'setProperty', id: 1, prop: 'href', value: url }])
      assert.equal(host.nodes.get(1).href, url)
      host.applyJson([{ op: 'setAttr', id: 2, name: 'src', value: url }])
      assert.equal(host.nodes.get(2).attributes.get('src'), url)
    }
  })
})
