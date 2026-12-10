/**
 * HTTP transport for the Bot API, with optional tunneling through a local
 * HTTP CONNECT or SOCKS5 proxy.
 *
 * Telegram is unreachable directly in some networks, so every request may be
 * routed through a proxy the user configures as one URL:
 *
 * - `http://127.0.0.1:7890` — HTTP CONNECT, optional `user:pass@`
 * - `https://127.0.0.1:8443` — CONNECT over TLS to the proxy
 * - `socks5://127.0.0.1:1080` — SOCKS5, optional username/password
 * - `socks5h://…` — same as socks5 (the proxy resolves the name)
 *
 * Only `https:` targets are tunneled, which is all the Bot API uses. Without a
 * proxy the request goes through the platform `fetch`.
 *
 * @module telegram-bridge/lib/http
 */

import net from 'node:net'
import tls from 'node:tls'

const DEFAULT_PORTS = { 'http:': 8080, 'https:': 8443, 'socks5:': 1080, 'socks5h:': 1080 }

/** A proxy URL that cannot be used. */
export class ProxyError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ProxyError'
  }
}

/**
 * Parse one proxy setting into its parts.
 * @param {unknown} raw Configured proxy URL; an empty value means "direct".
 * @returns {{ protocol: string, host: string, port: number, auth?: { username: string, password: string } } | null}
 *   Parsed proxy, or null when no proxy is configured.
 */
export function parseProxy(raw) {
  const value = String(raw ?? '').trim()
  if (value === '') return null
  // Telegram share links: tg://socks and t.me/socks carry a usable SOCKS5
  // endpoint; tg://proxy and t.me/proxy name an MTProto proxy, which only
  // relays the Telegram client protocol and cannot carry Bot API HTTPS.
  if (/^(?:tg:\/\/proxy|https?:\/\/t\.me\/proxy)\b/i.test(value)) {
    throw new ProxyError('this is an MTProto proxy link (tg://proxy): it relays Telegram client traffic and cannot carry Bot API HTTPS. Use a SOCKS5 or HTTP CONNECT proxy instead, for example socks5://127.0.0.1:1080.')
  }
  if (/^(?:tg:\/\/socks|https?:\/\/t\.me\/socks)\b/i.test(value)) {
    const params = new URL(value.replace(/^tg:\/\/socks/i, 'https://t.me/socks')).searchParams
    const host = String(params.get('server') ?? '').trim()
    const port = Number(params.get('port') ?? 1080)
    if (host === '') throw new ProxyError('socks link has no server')
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ProxyError('socks link has an invalid port')
    const user = params.get('user')
    const pass = params.get('pass')
    return {
      protocol: 'socks5:',
      host,
      port,
      auth: user ? { username: user, password: pass ?? '' } : undefined,
    }
  }
  let normalized = value
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(normalized)) normalized = `http://${normalized}`
  let url
  try {
    url = new URL(normalized)
  } catch {
    throw new ProxyError(`proxy URL is not valid: ${value}`)
  }
  const protocol = url.protocol.toLowerCase()
  if (!(protocol in DEFAULT_PORTS)) {
    throw new ProxyError(`unsupported proxy scheme "${protocol}"; use http, https, socks5 or socks5h`)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === '') throw new ProxyError(`proxy URL has no host: ${value}`)
  const port = url.port === '' ? DEFAULT_PORTS[protocol] : Number(url.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ProxyError(`proxy URL has an invalid port: ${value}`)
  const auth = url.username === ''
    ? undefined
    : { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) }
  return { protocol, host, port, auth }
}

/**
 * Read exact byte counts from a paused socket while preserving leftovers.
 */
class SocketReader {
  /**
   * @param {import('node:net').Socket} socket Connected socket.
   */
  constructor(socket) {
    this.socket = socket
    this.buffer = Buffer.alloc(0)
    this.waiter = null
    this.error = null
    this.ended = false
    this.onData = (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.#wake()
    }
    this.onEnd = () => {
      this.ended = true
      this.#wake()
    }
    this.onError = (error) => {
      this.error = error
      this.#wake()
    }
    socket.on('data', this.onData)
    socket.on('end', this.onEnd)
    socket.on('close', this.onEnd)
    socket.on('error', this.onError)
  }

  #wake() {
    if (this.waiter) {
      const waiter = this.waiter
      this.waiter = null
      waiter()
    }
  }

  /**
   * Wait until the buffer holds at least `size` bytes.
   * @param {number} size Wanted byte count.
   * @returns {Promise<void>} Resolves when enough bytes arrived.
   */
  async wait(size) {
    while (this.buffer.length < size) {
      if (this.error) throw this.error
      if (this.ended) throw new ProxyError('proxy closed the connection during the handshake')
      await new Promise((resolve) => {
        this.waiter = resolve
      })
    }
  }

  /**
   * Read exactly `size` bytes.
   * @param {number} size Byte count.
   * @returns {Promise<Buffer>} The bytes.
   */
  async read(size) {
    await this.wait(size)
    const out = this.buffer.subarray(0, size)
    this.buffer = this.buffer.subarray(size)
    return out
  }

  /** Detach the reader and hand buffered bytes back to the socket. */
  release() {
    this.socket.off('data', this.onData)
    this.socket.off('end', this.onEnd)
    this.socket.off('close', this.onEnd)
    this.socket.off('error', this.onError)
    if (this.buffer.length > 0) this.socket.unshift(this.buffer)
    this.buffer = Buffer.alloc(0)
    this.socket.pause()
  }
}

/**
 * Attach abort handling to a socket operation.
 * @param {AbortSignal | undefined} signal Caller cancellation.
 * @param {() => void} cancel Destroys the socket.
 * @returns {() => void} Removes the listener.
 */
function onAbort(signal, cancel) {
  if (!signal) return () => {}
  const handler = () => cancel()
  if (signal.aborted) {
    handler()
    return () => {}
  }
  signal.addEventListener('abort', handler, { once: true })
  return () => signal.removeEventListener('abort', handler)
}

/**
 * Open a TCP connection, honoring an abort signal.
 * @param {string} host Target host.
 * @param {number} port Target port.
 * @param {AbortSignal | undefined} signal Cancellation.
 * @param {(socket: import('node:net').Socket) => void} [setup] Extra socket setup.
 * @returns {Promise<import('node:net').Socket>} Connected socket.
 */
function connectTcp(host, port, signal, setup) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    setup?.(socket)
    const cleanup = onAbort(signal, () => {
      socket.destroy()
      reject(new ProxyError('request cancelled'))
    })
    socket.once('connect', () => {
      cleanup()
      resolve(socket)
    })
    socket.once('error', (error) => {
      cleanup()
      reject(error)
    })
  })
}

/**
 * Open a tunnel through an HTTP CONNECT proxy.
 * @param {NonNullable<ReturnType<typeof parseProxy>>} proxy Parsed proxy.
 * @param {string} host Target host.
 * @param {number} port Target port.
 * @param {AbortSignal | undefined} signal Cancellation.
 * @returns {Promise<import('node:net').Socket>} The tunneled socket.
 */
async function connectHttpProxy(proxy, host, port, signal) {
  const socket = await connectTcp(proxy.host, proxy.port, signal)
  const authority = `${host}:${port}`
  const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, 'Proxy-Connection: keep-alive']
  if (proxy.auth) {
    const encoded = Buffer.from(`${proxy.auth.username}:${proxy.auth.password}`).toString('base64')
    lines.push(`Proxy-Authorization: Basic ${encoded}`)
  }
  lines.push('', '')
  const reader = new SocketReader(socket)
  const cleanup = onAbort(signal, () => socket.destroy())
  try {
    socket.write(lines.join('\r\n'))
    let head = ''
    while (!head.includes('\r\n\r\n')) {
      const chunk = await reader.read(1)
      head += chunk.toString('latin1')
      if (head.length > 16_384) throw new ProxyError('proxy sent an oversized CONNECT response')
    }
    reader.release()
    const statusLine = head.split('\r\n')[0] ?? ''
    const match = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine)
    const status = match ? Number(match[1]) : 0
    if (status !== 200) {
      socket.destroy()
      throw new ProxyError(`proxy refused CONNECT to ${authority} (status ${status || 'unknown'})`)
    }
    return socket
  } finally {
    cleanup()
  }
}

/**
 * Open a tunnel through a SOCKS5 proxy (RFC 1928, username/password per RFC 1929).
 * @param {NonNullable<ReturnType<typeof parseProxy>>} proxy Parsed proxy.
 * @param {string} host Target host.
 * @param {number} port Target port.
 * @param {AbortSignal | undefined} signal Cancellation.
 * @returns {Promise<import('node:net').Socket>} The tunneled socket.
 */
async function connectSocks5(proxy, host, port, signal) {
  const socket = await connectTcp(proxy.host, proxy.port, signal)
  const reader = new SocketReader(socket)
  const cleanup = onAbort(signal, () => socket.destroy())
  try {
    const methods = proxy.auth ? [0x00, 0x02] : [0x00]
    socket.write(Buffer.from([0x05, methods.length, ...methods]))
    const greeting = await reader.read(2)
    if (greeting[0] !== 0x05) throw new ProxyError('proxy did not answer as SOCKS5')
    const method = greeting[1]
    if (method === 0xff) throw new ProxyError('proxy rejected every SOCKS5 authentication method')
    if (method === 0x02) {
      if (!proxy.auth) throw new ProxyError('proxy requires a username and password')
      const user = Buffer.from(proxy.auth.username, 'utf8')
      const password = Buffer.from(proxy.auth.password, 'utf8')
      if (user.length > 255 || password.length > 255) throw new ProxyError('SOCKS5 credentials are too long')
      socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([password.length]), password]))
      const reply = await reader.read(2)
      if (reply[1] !== 0x00) throw new ProxyError('SOCKS5 authentication failed')
    } else if (method !== 0x00) {
      throw new ProxyError(`proxy selected an unsupported SOCKS5 method (0x${method.toString(16)})`)
    }

    const hostBytes = Buffer.from(host, 'utf8')
    if (hostBytes.length > 255) throw new ProxyError('target host name is too long for SOCKS5')
    const request = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, hostBytes.length]),
      hostBytes,
      Buffer.from([(port >> 8) & 0xff, port & 0xff]),
    ])
    socket.write(request)
    const head = await reader.read(4)
    if (head[0] !== 0x05) throw new ProxyError('proxy sent an invalid SOCKS5 reply')
    const code = head[1]
    if (code !== 0x00) {
      const reasons = {
        1: 'general failure',
        2: 'connection not allowed',
        3: 'network unreachable',
        4: 'host unreachable',
        5: 'connection refused',
        6: 'TTL expired',
        7: 'command not supported',
        8: 'address type not supported',
      }
      throw new ProxyError(`SOCKS5 CONNECT to ${host}:${port} failed: ${reasons[code] || `code ${code}`}`)
    }
    if (head[3] === 0x01) await reader.read(4 + 2)
    else if (head[3] === 0x04) await reader.read(16 + 2)
    else if (head[3] === 0x03) {
      const length = (await reader.read(1))[0]
      await reader.read(length + 2)
    } else {
      throw new ProxyError('proxy sent an unknown SOCKS5 address type')
    }
    reader.release()
    return socket
  } finally {
    cleanup()
  }
}

/**
 * Open a raw socket to the target, directly or through the configured proxy.
 * @param {{ host: string, port: number, proxy: ReturnType<typeof parseProxy>, signal: AbortSignal | undefined }} options Connection facts.
 * @returns {Promise<import('node:net').Socket>} Connected socket.
 */
export async function openTunnel(options) {
  const { host, port, proxy, signal } = options
  if (!proxy) return connectTcp(host, port, signal)
  if (proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:') return connectSocks5(proxy, host, port, signal)
  return connectHttpProxy(proxy, host, port, signal)
}

/**
 * Wrap a tunneled socket in TLS.
 * @param {import('node:net').Socket} socket Tunneled socket.
 * @param {string} servername TLS server name.
 * @param {import('node:tls').ConnectionOptions} [extra] Additional TLS options.
 * @returns {Promise<import('node:tls').TLSSocket>} Secure socket.
 */
function secure(socket, servername, extra) {
  return new Promise((resolve, reject) => {
    const secureSocket = tls.connect({ socket, host: servername, servername, ...extra })
    secureSocket.once('secureConnect', () => {
      secureSocket.removeListener('error', reject)
      resolve(secureSocket)
    })
    secureSocket.once('error', reject)
  })
}

/**
 * Decode one complete chunked body.
 * @param {Buffer} buffer Bytes after the response headers.
 * @returns {{ body: Buffer } | null} Decoded body, or null while incomplete.
 */
function decodeChunked(buffer) {
  const parts = []
  let offset = 0
  while (true) {
    const lineEnd = buffer.indexOf('\r\n', offset)
    if (lineEnd < 0) return null
    const size = Number.parseInt(buffer.subarray(offset, lineEnd).toString('latin1').split(';')[0], 16)
    if (!Number.isFinite(size) || size < 0) throw new Error('invalid chunked response')
    offset = lineEnd + 2
    if (size === 0) {
      if (buffer.indexOf('\r\n', offset) < 0) return null
      return { body: Buffer.concat(parts) }
    }
    if (buffer.length < offset + size + 2) return null
    parts.push(buffer.subarray(offset, offset + size))
    offset += size + 2
  }
}

/**
 * Serialize and send one HTTP/1.1 request over a connected socket.
 * @param {import('node:net').Socket} socket Connected socket.
 * @param {{ method: string, path: string, host: string, headers: Record<string, string>, body?: string }} request Request facts.
 * @returns {Promise<{ status: number, text: string }>} Response.
 */
function httpRoundTrip(socket, request) {
  return new Promise((resolve, reject) => {
    let settled = false
    let raw = Buffer.alloc(0)
    let status = 0
    let headers = {}
    let chunked = false
    let expected = -1
    let parsedHeaders = false

    const fail = (error) => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(error)
    }
    const done = (body) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve({ status, text: body.toString('utf8') })
    }

    const payload = Buffer.from(request.body ?? '', 'utf8')
    const headerLines = [
      `${request.method} ${request.path} HTTP/1.1`,
      `Host: ${request.host}`,
      'Accept: application/json',
      `Content-Length: ${payload.length}`,
      'Connection: close',
    ]
    for (const [name, value] of Object.entries(request.headers)) {
      if (name.toLowerCase() === 'host' || name.toLowerCase() === 'content-length') continue
      headerLines.push(`${name}: ${value}`)
    }
    socket.write(Buffer.concat([Buffer.from(`${headerLines.join('\r\n')}\r\n\r\n`, 'latin1'), payload]))

    socket.on('data', (chunk) => {
      raw = Buffer.concat([raw, chunk])
      if (!parsedHeaders) {
        const index = raw.indexOf('\r\n\r\n')
        if (index < 0) {
          if (raw.length > 65_536) fail(new Error('oversized response headers'))
          return
        }
        const head = raw.subarray(0, index).toString('latin1')
        raw = raw.subarray(index + 4)
        parsedHeaders = true
        const lines = head.split('\r\n')
        const match = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0] ?? '')
        status = match ? Number(match[1]) : 0
        for (const line of lines.slice(1)) {
          const colon = line.indexOf(':')
          if (colon <= 0) continue
          headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
        }
        chunked = String(headers['transfer-encoding'] ?? '').toLowerCase().includes('chunked')
        const length = Number(headers['content-length'])
        expected = Number.isFinite(length) && length >= 0 ? length : -1
      }
      if (chunked) {
        const decoded = decodeChunked(raw)
        if (decoded) done(decoded.body)
        return
      }
      if (expected >= 0 && raw.length >= expected) done(raw.subarray(0, expected))
    })
    socket.on('end', () => {
      if (settled) return
      if (chunked) {
        try {
          const decoded = decodeChunked(raw)
          if (decoded) done(decoded.body)
          else fail(new Error('truncated chunked response'))
        } catch (error) {
          fail(error)
        }
        return
      }
      if (expected >= 0 && raw.length < expected) fail(new Error('truncated response'))
      else done(raw)
    })
    socket.on('error', fail)
    socket.on('timeout', () => fail(new Error('telegram request timed out')))
  })
}

/**
 * Perform one HTTP(S) request and return the raw response.
 * @param {{
 *   url: string,
 *   method?: string,
 *   headers?: Record<string, string>,
 *   body?: string,
 *   proxy?: string,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   tlsOptions?: import('node:tls').ConnectionOptions,
 * }} options Request options.
 * @returns {Promise<{ status: number, text: string }>} Response.
 */
export async function requestText(options) {
  const { url, method = 'GET', headers = {}, body, signal, timeoutMs = 30000, tlsOptions } = options
  const proxy = parseProxy(options.proxy)
  const target = new URL(url)

  if (!proxy) {
    // The platform fetch has no per-call deadline of its own, so a stalled
    // connection would hold the poll loop for its internal ceiling instead of
    // timeoutMs. Bound it the same way the tunneled path is bounded.
    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = typeof AbortSignal.any === 'function' && signal
      ? AbortSignal.any([signal, deadline])
      : (signal ?? deadline)
    const response = await fetch(url, { method, headers, body, signal: combined })
    return { status: response.status, text: await response.text() }
  }

  if (target.protocol !== 'https:') {
    throw new ProxyError('a proxy is configured, but the target is not HTTPS')
  }
  const port = target.port === '' ? 443 : Number(target.port)
  const socket = await openTunnel({ host: target.hostname, port, proxy, signal })
  socket.setTimeout(timeoutMs, () => socket.destroy(new Error('telegram request timed out')))
  const cleanup = onAbort(signal, () => socket.destroy(new Error('request cancelled')))
  try {
    const secureSocket = await secure(socket, target.hostname, tlsOptions)
    return await httpRoundTrip(secureSocket, {
      method,
      path: `${target.pathname}${target.search}`,
      host: target.host,
      headers,
      body,
    })
  } catch (error) {
    socket.destroy()
    throw error
  } finally {
    cleanup()
  }
}
