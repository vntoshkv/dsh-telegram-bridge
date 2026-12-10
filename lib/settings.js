/**
 * HTTP routes behind the plugin's own settings page.
 *
 * The Plugins page renders the client half of this bundle; that page reads and
 * writes settings through these two same-origin routes:
 *
 * - `GET  /plugins/telegram-bridge/settings` — current values and live status.
 * - `POST /plugins/telegram-bridge/settings` — save the bot token (as a
 *   credential record, never into configuration) and the non-secret fields
 *   (through the profile's config editor).
 * - `POST /plugins/telegram-bridge/test` — call `getMe` with the effective
 *   token so the page can prove the bot is reachable.
 *
 * @module telegram-bridge/lib/settings
 */

import { parseProxy } from './http.js'

const SETTINGS_PATH = '/plugins/telegram-bridge/settings'
const TEST_PATH = '/plugins/telegram-bridge/test'
const BODY_LIMIT = 64 * 1024
const DEFAULT_CREDENTIAL = 'TELEGRAM_BOT_TOKEN'

/**
 * Render one thrown value as a short message.
 * @param {unknown} error Thrown value.
 * @returns {string} Description.
 */
function describe(error) {
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message
  return String(error)
}

/**
 * Normalize a chat-id list into unique, non-empty strings.
 * @param {unknown} value Array or comma/whitespace separated string.
 * @returns {string[]} Normalized ids.
 */
export function normalizeChatIds(value) {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,;]+/)
      : []
  const ids = []
  for (const item of raw) {
    const id = String(item ?? '').trim()
    if (id === '' || !/^-?\d+$/.test(id)) continue
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * Write one JSON response.
 * @param {import('node:http').ServerResponse} res Response.
 * @param {number} statusCode Status.
 * @param {unknown} payload JSON body.
 */
function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/**
 * Read and parse a bounded JSON request body.
 * @param {import('node:http').IncomingMessage} req Request.
 * @returns {Promise<{ ok: true, value: any } | { ok: false, error: string }>} Parsed body.
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > BODY_LIMIT) return { ok: false, error: 'request body is too large' }
    chunks.push(chunk)
  }
  if (size === 0) return { ok: true, value: {} }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'request body must be a JSON object' }
    }
    return { ok: true, value: parsed }
  } catch {
    return { ok: false, error: 'request body must be valid JSON' }
  }
}

/**
 * Split an `authority` header value into its hostname.
 * @param {unknown} authority `host:port`, `[::1]:port` or a bare name.
 * @returns {string} Hostname without brackets or port.
 */
function hostnameOf(authority) {
  const value = String(authority ?? '').trim()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end > 0 ? value.slice(1, end) : ''
  }
  const colon = value.lastIndexOf(':')
  return colon > 0 ? value.slice(0, colon) : value
}

/**
 * Whether a hostname names this machine.
 * @param {string} hostname Hostname to test.
 * @returns {boolean} Whether it is a loopback name.
 */
function isLoopbackHostname(hostname) {
  const host = String(hostname ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  if (host === '' ) return false
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  return host === '::1' || /^127\./.test(host) || /^::ffff:127\./.test(host)
}

/**
 * Refuse a write that a foreign page initiated.
 *
 * Comparing `Origin` with `Host` is not enough on its own: a page served from a
 * name that resolves to 127.0.0.1 (DNS rebinding) carries a matching pair, so it
 * would pass. The listener therefore decides — when the web server is bound to a
 * loopback address, which is the default, only a loopback origin can be the real
 * settings page. A server deliberately bound elsewhere keeps the plain pair check.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {string} [bindHost] The web server's configured bind address.
 * @returns {boolean} Whether the request is same-origin.
 */
export function sameOrigin(req, bindHost = '') {
  const origin = req.headers.origin
  // A client that sends no Origin is not a browser: it is a process on this
  // machine, which the loopback listener already trusts.
  if (typeof origin !== 'string' || origin === '') return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.host !== String(req.headers.host ?? '')) return false
  const bound = String(bindHost ?? '').trim()
  // An unknown bind address is treated as loopback: refusing a setup that looks
  // foreign is safer than accepting a rebind window, and the ordinary local
  // request still passes.
  if (bound !== '' && !isLoopbackHostname(bound)) return true
  return isLoopbackHostname(url.hostname) && isLoopbackHostname(hostnameOf(req.headers.host))
}

/**
 * Read the settings the page shows.
 * @param {{ ctx: any, config: Record<string, any>, bridge: any, credentialRef: (name: string) => any }} options Route dependencies.
 * @returns {Promise<Record<string, any>>} Settings snapshot.
 */
async function snapshot(options) {
  const { ctx, config, bridge, credentialRef } = options
  const credentialName = String(config.tokenEnv ?? '').trim() || DEFAULT_CREDENTIAL
  let credential = { configured: false }
  try {
    const described = await ctx.credentials.describe(credentialRef(credentialName))
    credential = {
      configured: described?.configured === true,
      ...(typeof described?.masked === 'string' ? { masked: described.masked } : {}),
      ...(typeof described?.source === 'string' ? { source: described.source } : {}),
      writable: described?.writable !== false,
    }
  } catch (error) {
    credential = { configured: false, error: describe(error) }
  }
  return {
    token: {
      credentialName,
      configOverride: String(config.token ?? '').trim() !== '',
      ...credential,
    },
    allowedChatIds: normalizeChatIds(config.allowedChatIds),
    cwd: String(config.cwd ?? ''),
    proxyUrl: String(config.proxyUrl ?? ''),
    mirrorDesktopTurns: config.mirrorDesktopTurns !== false,
    formatMarkdown: config.formatMarkdown !== false,
    approvalTimeoutMinutes: Number(config.approvalTimeoutMinutes) || 15,
    bridge: typeof bridge?.status === 'function' ? bridge.status() : { active: false, chats: [] },
  }
}

/**
 * Apply one settings write.
 * @param {any} options Route dependencies.
 * @param {any} input Parsed request body.
 * @returns {Promise<{ status: number, payload: Record<string, any> }>} Response.
 */
async function applySettings(options, input) {
  const { ctx, config, credentialRef } = options
  const credentialName = String(config.tokenEnv ?? '').trim() || DEFAULT_CREDENTIAL
  const ref = credentialRef(credentialName)
  let tokenSaved = false

  try {
    if (input.clearToken === true) {
      await ctx.credentials.unset(ref)
      tokenSaved = true
    } else if (typeof input.token === 'string' && input.token.trim() !== '') {
      await ctx.credentials.set(ref, input.token.trim())
      tokenSaved = true
    }
  } catch (error) {
    return { status: 500, payload: { error: `cannot store the token: ${describe(error)}` } }
  }

  const patch = {}
  if (input.chatIds !== undefined) patch.allowedChatIds = normalizeChatIds(input.chatIds)
  if (typeof input.cwd === 'string') patch.cwd = input.cwd.trim()
  if (typeof input.proxyUrl === 'string') {
    const proxyUrl = input.proxyUrl.trim()
    try {
      parseProxy(proxyUrl)
    } catch (error) {
      return { status: 400, payload: { error: describe(error) } }
    }
    patch.proxyUrl = proxyUrl
  }
  if (typeof input.mirrorDesktopTurns === 'boolean') patch.mirrorDesktopTurns = input.mirrorDesktopTurns
  if (typeof input.formatMarkdown === 'boolean') patch.formatMarkdown = input.formatMarkdown
  if (input.approvalTimeoutMinutes !== undefined) {
    const minutes = Number(input.approvalTimeoutMinutes)
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) {
      return { status: 400, payload: { error: 'approvalTimeoutMinutes must be between 1 and 120' } }
    }
    patch.approvalTimeoutMinutes = Math.round(minutes)
  }

  const configChanged = Object.keys(patch).length > 0
  if (configChanged) {
    const entry = ctx.fiber?.entry
    const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
    if (entry === undefined || editor === undefined || typeof editor.edit !== 'function') {
      return {
        status: 409,
        payload: {
          error: 'this profile cannot save plugin configuration; change the plugin row in its config instead',
          tokenSaved,
        },
      }
    }
    try {
      await editor.edit(entry, (current) => ({ ...current, ...patch }))
    } catch (error) {
      return { status: 409, payload: { error: `cannot save settings: ${describe(error)}`, tokenSaved } }
    }
  }

  return {
    status: 200,
    payload: { ok: true, tokenSaved, configSaved: configChanged, restartRequired: configChanged },
  }
}

/**
 * Call Telegram with the effective token.
 * @param {any} options Route dependencies.
 * @returns {Promise<Record<string, any>>} Probe result.
 */
async function probe(options, input = {}) {
  const { config, Telegram } = options
  const draftToken = typeof input.token === 'string' ? input.token.trim() : ''
  const proxyUrl = typeof input.proxyUrl === 'string' ? input.proxyUrl.trim() : String(config.proxyUrl ?? '')
  let token = draftToken !== '' ? draftToken : String(config.token ?? '').trim()
  if (token === '') {
    try {
      const described = await options.ctx.credentials.describe(
        options.credentialRef(String(config.tokenEnv ?? '').trim() || DEFAULT_CREDENTIAL),
      )
      if (described?.configured !== true) return { ok: false, error: 'no bot token is configured yet' }
      const hit = await options.ctx.credentials.resolve(
        options.credentialRef(String(config.tokenEnv ?? '').trim() || DEFAULT_CREDENTIAL),
      )
      token = hit && typeof hit.value === 'string' ? hit.value.trim() : ''
    } catch (error) {
      return { ok: false, error: describe(error) }
    }
  }
  if (token === '') return { ok: false, error: 'no bot token is configured yet' }
  try {
    const me = await new Telegram(token, { proxy: proxyUrl }).getMe()
    return { ok: true, username: me?.username ?? null, name: me?.first_name ?? null, id: me?.id ?? null }
  } catch (error) {
    return { ok: false, error: describe(error) }
  }
}

/**
 * Register the settings routes on the Host web server.
 * @param {any} options Route dependencies.
 * @returns {() => void} Disposer.
 */
export function registerSettingsRoutes(options) {
  const { ctx, log } = options
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (!webServer || typeof webServer.register !== 'function') {
    log?.('warn', 'No web server in this profile: the settings page has no routes')
    return () => {}
  }

  const dispatch = async (req, res) => {
    try {
      const path = String(req.url ?? '').split('?')[0]
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (path !== TEST_PATH) return sendJson(res, 200, await snapshot(options))
      }
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
      if (!sameOrigin(req, typeof webServer.host === 'string' ? webServer.host : '')) {
        return sendJson(res, 403, { error: 'cross-origin request refused' })
      }
      const type = String(req.headers['content-type'] ?? '')
      if (!type.includes('application/json')) {
        return sendJson(res, 415, { error: 'content-type must be application/json' })
      }
      const body = await readJsonBody(req)
      if (!body.ok) return sendJson(res, 400, { error: body.error })
      if (path === TEST_PATH) return sendJson(res, 200, await probe(options, body.value))
      const result = await applySettings(options, body.value)
      return sendJson(res, result.status, result.payload)
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: describe(error) })
      else res.end()
    }
  }

  const handler = (req, res) => {
    void dispatch(req, res)
  }

  return ctx.effect(() => {
    const disposers = [
      webServer.register({ kind: 'exact', path: SETTINGS_PATH, handler }),
      webServer.register({ kind: 'exact', path: TEST_PATH, handler }),
    ]
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // Already removed.
        }
      }
    }
  })
}
