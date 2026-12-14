/**
 * Telegram bridge — control DeepSeek Harness from a Telegram chat.
 *
 * The plugin runs a long-polling Bot API client inside the Harness Host and
 * mirrors sessions both ways:
 *
 * - A chat message becomes a prompt in the chat's bound Session.
 * - Every turn of a bound Session — whichever client started it — is delivered
 *   back to the chat, so the Telegram conversation follows the desktop one.
 * - `approval/request` and `user-questions/request` answerers turn blocking
 *   Host questions into inline keyboards, so an unattended bot turn can still
 *   be authorized from the phone.
 *
 * Bindings live in one JSON document under the DSH home, never in the model
 * context, and every outbound message is plain text.
 *
 * Install with Plugin Manager **Add plugin** pointing at this directory.
 *
 * @module telegram-bridge
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { Telegram, TelegramError } from './lib/telegram.js'
import { StateStore } from './lib/state.js'
import { registerSettingsRoutes } from './lib/settings.js'
import { parseProxy } from './lib/http.js'
import { fitChunks, toTelegramHtml } from './lib/markdown.js'
import * as fmt from './lib/format.js'

/**
 * Resolve one shipped package from the running installation.
 *
 * A workspace-linked bundle brings no dependencies of its own, so the shipped
 * modules are located through the dsh installation anchors.
 * @param {string} spec Package specifier.
 * @returns {any} The loaded module.
 */
function resolveFromInstall(spec) {
  const anchors = []
  if (process.env.DSH_INSTALL_DIR) anchors.push(process.env.DSH_INSTALL_DIR)
  if (process.resourcesPath) {
    anchors.push(path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
    anchors.push(path.join(process.resourcesPath, 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
    anchors.push(path.join(process.resourcesPath, 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
  }
  const execDir = path.dirname(process.execPath)
  anchors.push(path.join(execDir, '..', 'Resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
  anchors.push(path.join(execDir, '..', 'Resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))

  for (const anchor of anchors) {
    try {
      return createRequire(path.join(anchor, 'package.json'))(spec)
    } catch (error) {
      if (error && error.code === 'MODULE_NOT_FOUND') continue
      throw error
    }
  }
  throw new Error(`cannot resolve ${spec} from the DSH installation`)
}

const schemastery = resolveFromInstall('@deepseek-ai/schemastery')
const z = schemastery.default ?? schemastery
const homePaths = resolveFromInstall('@deepseek-ai/dsh-home-paths')
const credentialsModule = resolveFromInstall('@deepseek-ai/dsh-credentials')
const credentialRef = credentialsModule.credentialRef ?? ((name) => name)

/** This package's version, reported by the settings page so a stale build is visible. */
const VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? '')
  } catch {
    return ''
  }
})()

/** Credential name used when `tokenEnv` is left at its default. */
const DEFAULT_CREDENTIAL = 'TELEGRAM_BOT_TOKEN'
/** Telegram's own per-message ceiling, in characters. */
const TELEGRAM_LIMIT = 4096
/** How long a chat question waits before it is skipped. */
const QUESTION_TIMEOUT_MS = 10 * 60 * 1000

const HELP = [
  '🤖 Мост DeepSeek Harness',
  '',
  'Отправьте текст — он уйдёт в активную сессию, ответ придёт сюда.',
  '',
  '/new [папка] — новая сессия в папке (по умолчанию из настроек)',
  '/sessions — последние сессии',
  '/open <номер|id> — открыть существующую сессию',
  '/close — отвязать чат от сессии',
  '/stop — прервать текущий ход',
  '/status — что сейчас открыто',
  '/model — список моделей; /model provider/model выбрать',
  '/goal — цель сессии; /goal pause|resume|complete|clear',
  '/menu — меню кнопками',
  '/help — эта справка',
  '',
  'Команды, список сессий, подтверждения инструментов и вопросы агента приходят кнопками.',
].join('\n')

/** Short screen shown by /start and /menu; the long list stays behind /help. */
const MENU_TEXT = [
  '🤖 Мост DeepSeek Harness',
  '',
  'Отправьте текст — он уйдёт в активную сессию, ответ придёт сюда.',
  'Выберите действие кнопкой. Аргументы команд и параметры — в /help.',
].join('\n')

/** Actions under every delivered answer, so the chat never dead-ends. */
const ANSWER_MENU = {
  inline_keyboard: [
    [{ text: '☰ Меню', callback_data: 'c:menu' }, { text: '📂 Сессии', callback_data: 'c:sessions' }],
  ],
}

/** Single button that returns from the long help text to the button screen. */
const BACK_TO_MENU = { inline_keyboard: [[{ text: '☰ Меню', callback_data: 'c:menu' }]] }

/** Inline menu offered by /start, /help and /menu. */
const MENU = {
  inline_keyboard: [
    [{ text: '🆕 Новая сессия', callback_data: 'c:new' }, { text: '📂 Сессии', callback_data: 'c:sessions' }],
    [{ text: '📊 Статус', callback_data: 'c:status' }, { text: '⏹ Остановить', callback_data: 'c:stop' }],
    [{ text: '🧠 Модель', callback_data: 'c:model' }, { text: '🎯 Цель', callback_data: 'c:goal' }],
  ],
}

/** Actions offered right after a session is opened. */
const OPENED = {
  inline_keyboard: [
    [{ text: '☰ Меню', callback_data: 'c:menu' }, { text: '📂 Сессии', callback_data: 'c:sessions' }],
    [{ text: '📊 Статус', callback_data: 'c:status' }, { text: '⏹ Остановить', callback_data: 'c:stop' }],
  ],
}

/**
 * Report which answerer services this context can actually reach.
 *
 * A dependency declared in `inject` is not proof that the service is visible:
 * the profile may compose the plugin in an isolated world. Logging it turns a
 * silent listener into a diagnosable fact.
 * @param {any} ctx Plugin context.
 * @returns {string} Service availability summary.
 */
function describeServices(ctx) {
  const probe = (name) => {
    try {
      return typeof ctx[name] === 'object' && ctx[name] !== null ? 'yes' : 'no'
    } catch {
      return 'throws'
    }
  }
  // Never touch `ctx.root`: DSH 0.3 rejects it without an explicit inject and
  // the throw would fail the whole plugin activation.
  return `userQuestions=${probe('userQuestions')} approval=${probe('approval')}`
}

/**
 * Describe the scope tag of a context.
 *
 * Answerers are dispatched with `scopeTarget(agent, agent)`: an untagged
 * listener receives every agent, a tagged one only its own subtree. Knowing
 * which one this plugin is decides whether a silent answerer is a scope problem.
 * @param {any} ctx Plugin context.
 * @returns {string} `untagged` or the tag.
 */
function describeScope(ctx) {
  try {
    const scopeModule = resolveFromInstall('@deepseek-ai/dsh-scope')
    const tag = typeof scopeModule.scopeOf === 'function' ? scopeModule.scopeOf(ctx) : undefined
    return tag === undefined ? 'untagged' : String(tag)
  } catch {
    return 'unknown'
  }
}

/** Plugin configuration. */
export const Config = z.object({
  token: z.string().role('secret').default(''),
  tokenEnv: z.string().role('credential-ref').default(DEFAULT_CREDENTIAL),
  allowedChatIds: z.array(z.union([z.number(), z.string()])).default([]),
  cwd: z.string().default(''),
  agentPreset: z.string().default(''),
  statePath: z.string().default(''),
  proxyUrl: z.string().default(''),
  chunkChars: z.number().step(1).min(500).max(4000).default(3800),
  mirrorDesktopTurns: z.boolean().default(true),
  formatMarkdown: z.boolean().default(true),
  approvalTimeoutMinutes: z.number().step(1).min(1).max(120).default(15),
  pollTimeoutSeconds: z.number().step(1).min(5).max(49).default(45),
})

/** Services this plugin cannot work without. */
// `userQuestions` and `approval` are declared because Cordis filters a service's
// events to the plugins that depend on it: without them the answerer listeners
// are registered but never called, and questions silently go to the desktop.
export const inject = ['sessionController', 'agents', 'credentials', 'userQuestions', 'approval']

/**
 * Render one thrown value for a chat message.
 * @param {unknown} error Thrown value.
 * @returns {string} Single-line description.
 */
function describe(error) {
  if (error instanceof TelegramError) return error.description || error.message
  if (error && typeof error === 'object') {
    const message = error.message
    if (typeof message === 'string' && message !== '') return fmt.truncate(message, 700)
  }
  return fmt.truncate(String(error), 700)
}

/**
 * Resolve the state file path from configuration.
 * @param {Record<string, any>} config Plugin configuration.
 * @returns {string} Absolute path.
 */
function stateFile(config) {
  const custom = String(config.statePath ?? '').trim()
  if (custom === '') return homePaths.dshHomePath('telegram-bridge', 'state.json')
  return path.isAbsolute(custom) ? custom : homePaths.dshHomePath(custom)
}

/** One running bridge: polling loop, session mirror, and interactive answerers. */
class Bridge {
  /**
   * @param {any} ctx Plugin context.
   * @param {Record<string, any>} config Plugin configuration.
   */
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config
    this.abort = new AbortController()
    this.state = new StateStore(stateFile(config))
    this.botUsername = null
    this.lastPollError = null
    /** @type {Telegram | null} */
    this.api = null
    /** @type {Map<string, any>} `${sessionId}#${turn}` → turn delivery state. */
    this.turns = new Map()
    /** @type {Map<string, any>} Approval token → pending decision. */
    this.approvals = new Map()
    /** @type {Map<string, any>} Question token → pending question. */
    this.questions = new Map()
    /** @type {Map<string, any>} Chat id → waiter for a free-text answer. */
    this.answerWaiters = new Map()
    /** @type {Map<string, any[]>} Chat id → last `/sessions` page. */
    this.lists = new Map()
    /** @type {Map<string, number>} Session id → prompts admitted from Telegram. */
    this.prompts = new Map()
    /** @type {Map<string, number>} Chat id → last pairing-hint time. */
    this.hinted = new Map()
    /** Recent decisions of the answerer hooks, exposed for diagnostics. */
    this.trace = []
    /** Short identity of this bridge instance, so duplicates are visible. */
    this.instanceId = ''
    this.questionSeq = 0
    this.typingTimer = null
    this.disposers = []
  }

  /** Start polling and register listeners; returns the teardown. */
  start() {
    this.disposers.push(this.ctx.on('session/event', (session, event) => this.#onSessionEvent(session, event)))
    // `prepend` matters: the web client answers these waterfalls too, and it is
    // registered by the base bundle before this plugin. Without priority the
    // connected GUI claims every request and the chat never sees one.
    this.disposers.push(this.ctx.on('approval/request', (request, next) => this.#onApproval(request, next), { prepend: true }))
    this.disposers.push(this.ctx.on('user-questions/request', (request, next) => this.#onQuestion(request, next), { prepend: true }))
    this.typingTimer = setInterval(() => this.#pokeTyping(), 4500)
    this.typingTimer.unref?.()
    this.instanceId = randomUUID().slice(0, 6)
    this.#log('info', `bridge instance ${this.instanceId} started (pid ${process.pid}) scope=${describeScope(this.ctx)} services=${describeServices(this.ctx)}`)
    this.disposers.push(
      registerSettingsRoutes({
        ctx: this.ctx,
        config: this.config,
        bridge: this,
        credentialRef,
        Telegram,
        log: (level, message) => this.#log(level, message),
      }),
    )
    void this.#boot()
    return () => this.#dispose()
  }

  /**
   * Whether one chat may use the bot.
   * @param {number|string} chatId Telegram chat id.
   * @returns {boolean} Allowlist decision, read live from the configuration.
   */
  #isAllowed(chatId) {
    const ids = Array.isArray(this.config.allowedChatIds) ? this.config.allowedChatIds : []
    const key = String(chatId).trim()
    return ids.some((id) => String(id).trim() === key)
  }

  /**
   * Live state for the settings page.
   * @returns {Record<string, any>} Status snapshot.
   */
  status() {
    return {
      version: VERSION,
      instance: this.instanceId,
      trace: this.trace.slice(-12),
      active: this.api !== null && !this.abort.signal.aborted,
      botUsername: this.botUsername,
      lastError: this.lastPollError,
      statePath: this.state.file,
      chats: this.state.chats().map((entry) => ({ chatId: entry.chatId, sessionId: entry.sessionId })),
    }
  }

  /** Load persisted state, then poll until the plugin unloads. */
  async #boot() {
    await this.state.load()
    await this.#poll()
  }

  /** Release every external resource this bridge owns. */
  #dispose() {
    this.abort.abort()
    if (this.typingTimer !== null) clearInterval(this.typingTimer)
    for (const dispose of this.disposers) {
      try {
        dispose()
      } catch {
        // A listener already removed itself.
      }
    }
    this.disposers = []
    // Progress lines of in-flight turns would otherwise outlive the plugin and
    // sit in the chat as a permanent "⚙️" from a turn that no longer exists.
    const api = this.api
    for (const state of this.turns.values()) {
      state.closed = true
      if (api && state.progressId !== null) api.deleteMessage(state.chatId, state.progressId).catch(() => {})
    }
    this.turns.clear()
    for (const entry of [...this.approvals.values()]) entry.settle('unavailable')
    for (const entry of this.answerWaiters.values()) entry.resolve(null)
    this.answerWaiters.clear()
    void this.state.flush()
  }

  /**
   * Resolve the bot token from the credential store.
   * @returns {Promise<string | undefined>} Token, when configured and present.
   */
  async #token() {
    const direct = String(this.config.token ?? '').trim()
    if (direct !== '') return direct
    const name = String(this.config.tokenEnv ?? '').trim()
    if (name === '') return undefined
    try {
      const hit = await this.ctx.credentials.resolve(credentialRef(name))
      return hit && typeof hit.value === 'string' && hit.value.trim() !== '' ? hit.value.trim() : undefined
    } catch (error) {
      this.#log('warn', `cannot read credential ${name}: ${describe(error)}`)
      return undefined
    }
  }

  /** Long-poll Telegram forever, backing off on failures. */
  async #poll() {
    let announced = false
    while (!this.abort.signal.aborted) {
      const token = await this.#token()
      if (!token) {
        if (!announced) {
          announced = true
          this.#log('warn', `no bot token: set credential ${this.config.tokenEnv || DEFAULT_CREDENTIAL} or the plugin's token field`)
        }
        await sleep(15000, this.abort.signal)
        continue
      }
      announced = false
      try {
        parseProxy(this.config.proxyUrl)
      } catch (error) {
        const message = describe(error)
        this.lastPollError = message
        if (this.reportedProxyError !== message) {
          this.reportedProxyError = message
          this.#log('warn', message)
        }
        await sleep(30000, this.abort.signal)
        continue
      }
      this.reportedProxyError = null
      const api = new Telegram(token, { signal: this.abort.signal, proxy: this.config.proxyUrl })
      this.api = api
      try {
        if (this.botUsername === null) {
          const me = await api.getMe()
          this.botUsername = typeof me?.username === 'string' && me.username !== '' ? me.username : null
        }
        const updates = await api.getUpdates(this.state.offset, Number(this.config.pollTimeoutSeconds) || 45)
        this.lastPollError = null
        for (const update of updates) {
          this.state.offset = update.update_id + 1
          // Never await an update: answering an approval or a question waits for
          // the next update, which the same loop could not fetch while blocked.
          // Dispatching keeps polling alive so the tap that settles a card
          // arrives at all.
          void this.#handleUpdate(api, update).catch((error) => {
            this.#log('warn', `update failed: ${describe(error)}`)
            void this.#reportFailure(api, update, error)
          })
        }
        if (updates.length > 0) await this.state.flush()
      } catch (error) {
        if (this.abort.signal.aborted) break
        const rejected = error instanceof TelegramError && error.status === 401
        if (rejected) {
          this.botUsername = null
          this.api = null
        }
        this.lastPollError = describe(error)
        const wait = rejected
          ? 30000
          : error instanceof TelegramError && error.retryAfter
            ? error.retryAfter * 1000
            : 4000
        this.#log('warn', `poll failed: ${describe(error)}`)
        await sleep(wait, this.abort.signal)
      }
    }
  }

  /**
   * Dispatch one Bot API update.
   * @param {Telegram} api Client.
   * @param {any} update Update payload.
   */
  async #handleUpdate(api, update) {
    if (update.callback_query) return this.#onCallback(api, update.callback_query)
    const message = update.message
    if (!message) return
    const chatId = message.chat?.id
    if (chatId === undefined) return
    if (!this.#isAllowed(chatId)) return this.#hintPairing(api, chatId)
    if (typeof message.text !== 'string' || message.text.trim() === '') {
      if (message.photo || message.document || message.voice || message.audio) {
        await this.#send(api, chatId, 'Пока поддерживается только текст.')
      }
      return
    }
    const text = message.text.trim()
    if (text.startsWith('/')) return this.#onCommand(api, chatId, text)
    const waiter = this.answerWaiters.get(String(chatId))
    if (waiter) {
      this.answerWaiters.delete(String(chatId))
      waiter.resolve(text)
      return
    }
    return this.#onPrompt(api, chatId, text)
  }

  /**
   * Tell the chat that its command failed.
   *
   * Without this an exception inside a command is only logged, and the chat
   * waits for an answer that never comes.
   * @param {Telegram} api Client.
   * @param {any} update Failing update.
   * @param {unknown} error Thrown value.
   */
  async #reportFailure(api, update, error) {
    const chatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id
    if (chatId === undefined || !this.#isAllowed(chatId)) return
    this.#trace('update-failed', { error: describe(error).slice(0, 160) })
    await this.#send(api, chatId, `⚠️ Не удалось выполнить: ${describe(error)}`)
  }

  /**
   * Tell an unknown chat which id to allowlist, at most once a minute.
   * @param {Telegram} api Client.
   * @param {number} chatId Unknown chat.
   */
  async #hintPairing(api, chatId) {
    const key = String(chatId)
    const last = this.hinted.get(key) ?? 0
    if (Date.now() - last < 60000) return
    this.hinted.set(key, Date.now())
    await this.#send(
      api,
      chatId,
      [
        '🔒 Этот чат не подключён к DeepSeek Harness.',
        '',
        `Chat ID: ${chatId}`,
        '',
        'Откройте настройки плагина Telegram bridge и добавьте этот номер в allowedChatIds.',
      ].join('\n'),
    )
  }

  /**
   * Route one slash command.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   * @param {string} text Raw command line.
   */
  async #onCommand(api, chatId, text) {
    const [head, ...rest] = text.split(/\s+/)
    const command = head.replace(/@[\w_]+$/, '').toLowerCase()
    const argument = rest.join(' ').trim()
    switch (command) {
      case '/start':
      case '/menu':
        return this.#send(api, chatId, MENU_TEXT, { reply_markup: MENU })
      case '/help':
        return this.#send(api, chatId, HELP, { reply_markup: BACK_TO_MENU })
      case '/new':
        return this.#createSession(api, chatId, argument)
      case '/sessions':
        return this.#listSessions(api, chatId, argument)
      case '/open':
        return this.#openSession(api, chatId, argument)
      case '/close':
        return this.#closeSession(api, chatId)
      case '/stop':
        return this.#stop(api, chatId)
      case '/status':
        return this.#status(api, chatId)
      case '/model':
        return this.#model(api, chatId, argument)
      case '/goal':
        return this.#goal(api, chatId, argument)
      case '/skip': {
        const waiter = this.answerWaiters.get(String(chatId))
        if (!waiter) return this.#send(api, chatId, 'Сейчас нечего пропускать.')
        this.answerWaiters.delete(String(chatId))
        waiter.resolve(null)
        return undefined
      }
      default:
        return this.#send(api, chatId, `Неизвестная команда: ${command}`, { reply_markup: MENU })
    }
  }

  /**
   * Create a Session and bind the chat to it.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   * @param {string} argument Optional directory.
   * @param {boolean} [announce] Whether to describe the new session.
   * @returns {Promise<string>} The new session id.
   */
  async #createSession(api, chatId, argument, announce = true) {
    const cwd = argument !== '' ? argument : String(this.config.cwd ?? '').trim()
    const preset = String(this.config.agentPreset ?? '').trim()
    const created = await this.ctx.sessionController.create({
      ...(cwd !== '' ? { cwd } : {}),
      ...(preset !== '' ? { agentPreset: preset } : {}),
    })
    this.state.bind(chatId, created.sessionId)
    await this.state.flush()
    if (announce) {
      await this.#send(
        api,
        chatId,
        [`🆕 Сессия ${fmt.shortId(created.sessionId)}`, cwd !== '' ? `Папка: ${cwd}` : '', '', 'Отправьте задачу текстом.']
          .filter((line) => line !== '')
          .join('\n'),
      )
    }
    return created.sessionId
  }

  /**
   * List recent sessions and remember the page for `/open`.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   * @param {string} argument Optional page size.
   */
  async #listSessions(api, chatId, argument) {
    const size = Math.max(1, Math.min(20, Number.parseInt(argument, 10) || 10))
    const items = await this.#sessions()
    if (items.length === 0) return this.#send(api, chatId, 'Сессий пока нет. Начните с /new.')
    const rows = items.slice(0, size)
    this.lists.set(String(chatId), rows)
    const bound = this.state.chat(chatId)?.sessionId
    const lines = rows.map((item, index) => {
      const marker = item.sessionId === bound ? '▸' : ' '
      const running = item.running ? ' · ⏳' : ''
      return `${marker} ${index + 1}. ${fmt.titleOf(item)} — ${fmt.timeAgo(item.updatedAt)} · ${fmt.shortId(item.sessionId)}${running}`
    })
    lines.push('', 'Нажмите сессию, чтобы открыть её.')
    const keyboard = {
      inline_keyboard: [
        ...rows.map((item, index) => [{
          text: `${item.sessionId === bound ? '▸ ' : ''}${index + 1}. ${fmt.truncate(fmt.titleOf(item), 44)}`,
          callback_data: `o:${item.sessionId}`,
        }]),
        [
          { text: '🔄 Обновить', callback_data: 'c:sessions' },
          { text: '🆕 Новая', callback_data: 'c:new' },
          { text: '☰ Меню', callback_data: 'c:menu' },
        ],
      ],
    }
    await this.#send(api, chatId, lines.join('\n'), { reply_markup: keyboard })
  }

  /**
   * Read visible sessions, falling back to live sessions when the controller
   * cannot serve the list.
   * @returns {Promise<any[]>} Summary rows, most recent first.
   */
  async #sessions() {
    try {
      const page = await this.ctx.sessionController.list({}, this.abort.signal)
      return (page.items ?? []).filter((item) => item.origin !== 'subagent')
    } catch (error) {
      this.#log('warn', `session list failed: ${describe(error)}`)
      const store = this.ctx.get('sessions')
      const sessions = typeof store?.list === 'function' ? store.list() : []
      return sessions.map((session) => ({
        sessionId: session.id,
        updatedAt: Number(session.header?.createdAt) || Date.now(),
        running: false,
        blank: false,
        cwd: session.header?.cwd,
      }))
    }
  }

  /**
   * Bind the chat to an existing session and show a short history preview.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   * @param {string} argument Index or id.
   */
  async #openSession(api, chatId, argument) {
    if (argument === '') {
      return this.#send(api, chatId, 'Выберите сессию в /sessions или укажите её номер и id: /open 3')
    }
    let items = await this.#sessions()
    let sessionId
    if (/^\d+$/.test(argument)) {
      const key = String(chatId)
      let rows = this.lists.get(key) ?? []
      // The page may be gone: the plugin restarted, or /sessions was never sent
      // in this chat. Resolve the number against a fresh list instead of
      // refusing a command the user just read about.
      if (!rows[Number(argument) - 1]) {
        rows = items.slice(0, 20)
        this.lists.set(key, rows)
      }
      const row = rows[Number(argument) - 1]
      if (!row) return this.#send(api, chatId, 'Нет такого номера — обновите список командой /sessions.')
      sessionId = row.sessionId
    } else {
      const exact = items.find((item) => item.sessionId === argument)
      const prefix = exact ?? items.find((item) => item.sessionId.startsWith(argument))
      if (!prefix) return this.#send(api, chatId, `Сессия ${argument} не найдена.`)
      sessionId = prefix.sessionId
    }
    this.state.bind(chatId, sessionId)
    await this.state.flush()
    items = await this.#sessions()
    const summary = items.find((item) => item.sessionId === sessionId)
    const entries = await this.#history(sessionId)
    const lines = [`📂 Открыта сессия ${fmt.shortId(sessionId)}`]
    if (summary) {
      lines.push(fmt.titleOf(summary))
      if (summary.cwd) lines.push(`Папка: ${summary.cwd}`)
    }
    lines.push(
      summary?.running === true
        ? 'Сейчас выполняется ход — отправленный текст встанет в очередь.'
        : 'Можно писать текст: он уйдёт в эту сессию, ответ придёт сюда.',
      '',
    )
    if (entries.length === 0) {
      lines.push('История пуста — можно писать задачу.')
    } else {
      const last = entries[entries.length - 1]
      const earlier = entries.slice(-4, -1)
      if (earlier.length > 0) {
        lines.push(`Ранее, кратко (${earlier.length}):`)
        for (const entry of earlier) {
          const mark = entry.role === 'user' ? '👤' : '🤖'
          lines.push(`${mark} ${fmt.truncate(entry.text.replace(/\s+/g, ' '), 140)}`)
        }
        lines.push('')
      }
      lines.push(last.role === 'user' ? 'Ваше последнее сообщение:' : 'Последний ответ:')
      lines.push('')
      // Full text: a long answer is split across messages instead of shortened.
      lines.push(last.text)
    }
    await this.#sendLong(api, chatId, lines.join('\n'), { reply_markup: OPENED })
  }

  /**
   * Read the most recent messages of a session, oldest first.
   * @param {string} sessionId Session identity.
   * @returns {Promise<Array<{ role: 'user' | 'assistant', text: string }>>} Messages.
   */
  async #history(sessionId) {
    try {
      const page = await this.ctx.sessionController.events(
        { address: { kind: 'session', sessionId }, maxMessages: 12 },
        this.abort.signal,
      )
      /** @type {Array<{ role: 'user' | 'assistant', text: string }>} */
      const entries = []
      for (const record of page.records ?? []) {
        if (record.type !== 'event') continue
        const event = record.event
        if (!event || typeof event !== 'object') continue
        if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
          const text = fmt.userText(event.data)
          if (text !== '') entries.push({ role: 'user', text })
        } else if (event.type === 'assistant/message') {
          const text = fmt.answerOf(event.data?.message)
          if (text !== '') entries.push({ role: 'assistant', text })
        }
      }
      return entries
    } catch (error) {
      this.#log('warn', `history failed: ${describe(error)}`)
      return []
    }
  }

  /**
   * Remove the chat's binding.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   */
  async #closeSession(api, chatId) {
    const binding = this.state.chat(chatId)
    if (!binding) return this.#send(api, chatId, 'Чат и так не привязан.')
    this.state.unbind(chatId)
    await this.state.flush()
    await this.#send(api, chatId, `Отвязано от сессии ${fmt.shortId(binding.sessionId)}. Сессия продолжает существовать.`)
  }

  /**
   * Cancel the running turn of the bound session.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   */
  async #stop(api, chatId) {
    const binding = this.state.chat(chatId)
    if (!binding) return this.#send(api, chatId, 'Нет активной сессии.')
    try {
      this.ctx.sessionController.cancel({ sessionId: binding.sessionId })
      await this.#send(api, chatId, '⏹ Отправил запрос на остановку.')
    } catch (error) {
      await this.#send(api, chatId, `Нечего останавливать: ${describe(error)}`)
    }
  }

  /**
   * Describe the chat binding and the session's live state.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   */
  async #status(api, chatId) {
    const binding = this.state.chat(chatId)
    if (!binding) return this.#send(api, chatId, 'Нет активной сессии. /new — создать, /sessions — выбрать.')
    const lines = [`🔗 Сессия ${fmt.shortId(binding.sessionId)}`]
    const rows = await this.#sessions()
    const summary = rows.find((item) => item.sessionId === binding.sessionId)
    if (summary) {
      lines.push(`Название: ${fmt.titleOf(summary)}`)
      if (summary.cwd) lines.push(`Папка: ${summary.cwd}`)
      lines.push(`Активность: ${fmt.timeAgo(summary.updatedAt)}`)
    }
    try {
      const state = await this.ctx.sessionController.state({ sessionId: binding.sessionId }, this.abort.signal)
      lines.push(`Ход: ${state.running ? 'выполняется' : 'ожидает'}`)
      if (Array.isArray(state.queue) && state.queue.length > 0) lines.push(`В очереди: ${state.queue.length}`)
      if (Array.isArray(state.pendingInput) && state.pendingInput.length > 0) {
        lines.push(`Ждёт ответа: ${state.pendingInput.join(', ')}`)
      }
    } catch {
      // A cold session has no readable live state.
    }
    await this.#send(api, chatId, lines.join('\n'))
  }

  /**
   * Show the model catalog or select a route for the bound session.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   * @param {string} argument Optional `provider/model`.
   */
  async #model(api, chatId, argument) {
    let catalog
    try {
      catalog = await this.ctx.sessionController.modelCatalog()
    } catch (error) {
      return this.#send(api, chatId, `Каталог моделей недоступен: ${describe(error)}`)
    }
    if (argument === '') {
      const lines = [`🧠 По умолчанию: ${catalog.default.provider}/${catalog.default.model}`]
      for (const group of catalog.groups ?? []) {
        for (const model of group.models ?? []) lines.push(`· ${group.id}/${model.id}${model.reasoning ? ' (reasoning)' : ''}`)
      }
      lines.push('', 'Выбрать: /model provider/model')
      return this.#send(api, chatId, fmt.truncate(lines.join('\n'), TELEGRAM_LIMIT - 100))
    }
    const binding = this.state.chat(chatId)
    if (!binding) return this.#send(api, chatId, 'Сначала создайте или откройте сессию.')
    const slash = argument.indexOf('/')
    if (slash <= 0 || slash === argument.length - 1) {
      return this.#send(api, chatId, 'Формат: /model provider/model, например /model deepseek/deepseek-chat')
    }
    const provider = argument.slice(0, slash)
    const model = argument.slice(slash + 1)
    try {
      const selected = await this.ctx.sessionController.selectModel({ sessionId: binding.sessionId, provider, model })
      await this.#send(api, chatId, `🧠 Модель: ${selected.selected.provider}/${selected.selected.model}`)
    } catch (error) {
      await this.#send(api, chatId, `Не удалось выбрать модель: ${describe(error)}`)
    }
  }

  /**
   * Show or mutate the bound session's goal.
   * @param {Telegram} api Client.
   * @param {number} chatId Target chat.
   * @param {string} argument Optional verb.
   */
  async #goal(api, chatId, argument) {
    const goals = this.ctx.get('goals')
    if (!goals) return this.#send(api, chatId, 'Сервис целей не подключён в этом профиле.')
    const binding = this.state.chat(chatId)
    if (!binding) return this.#send(api, chatId, 'Нет активной сессии.')
    const agent = await this.#agentFor(binding.sessionId)
    if (!agent) return this.#send(api, chatId, 'Сессия не активна — отправьте сообщение, чтобы её загрузить.')
    const view = goals.get(agent)
    if (!view) return this.#send(api, chatId, 'У сессии нет цели.')
    const verb = argument.toLowerCase()
    if (verb !== '') {
      try {
        const ref = { id: view.id, revision: view.revision }
        if (verb === 'pause') goals.pause(agent, ref)
        else if (verb === 'resume') goals.resume(agent, ref)
        else if (verb === 'complete') goals.complete(agent, ref)
        else if (verb === 'clear') goals.clear(agent, ref)
        else return this.#send(api, chatId, 'Использование: /goal [pause|resume|complete|clear]')
      } catch (error) {
        return this.#send(api, chatId, `Не удалось: ${describe(error)}`)
      }
    }
    const current = goals.get(agent)
    if (!current) return this.#send(api, chatId, '🎯 Цель очищена.')
    await this.#send(
      api,
      chatId,
      [
        `🎯 ${current.objective}`,
        '',
        `Фаза: ${current.phase}`,
        `Раунды: ${current.roundsStarted}/${current.maxGoalRounds}`,
        `Автопродолжение: ${current.activation}`,
        current.blockedReason ? `Блокер: ${current.blockedReason.code} — ${current.blockedReason.message}` : '',
      ]
        .filter((line) => line !== '')
        .join('\n'),
    )
  }

  /**
   * Resolve the live agent of a session, resuming it when possible.
   * @param {string} sessionId Session identity.
   * @returns {Promise<any | undefined>} Agent handle.
   */
  async #agentFor(sessionId) {
    const live = this.ctx.agents.get(sessionId)
    if (live) return live
    try {
      const result = await this.ctx.sessionController.resolveAgent(sessionId)
      return result && result.agent ? result.agent : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Deliver free text as a prompt, creating a session when the chat has none.
   * @param {Telegram} api Client.
   * @param {number} chatId Source chat.
   * @param {string} text Prompt text.
   */
  async #onPrompt(api, chatId, text) {
    let binding = this.state.chat(chatId)
    if (!binding) {
      const sessionId = await this.#createSession(api, chatId, '', false)
      binding = { sessionId }
      await this.#send(api, chatId, `🆕 Новая сессия ${fmt.shortId(sessionId)}`)
    }
    await this.#prompt(api, chatId, binding.sessionId, text)
  }

  /**
   * Admit one prompt into a session.
   * @param {Telegram} api Client.
   * @param {number} chatId Source chat.
   * @param {string} sessionId Target session.
   * @param {string} text Prompt text.
   */
  async #prompt(api, chatId, sessionId, text) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)
    timer.unref?.()
    // A queued prompt leaves no trace in the chat until its turn starts, which
    // can be minutes later; say so now instead of staying silent.
    const busy = await this.#isRunning(sessionId)
    this.prompts.set(sessionId, (this.prompts.get(sessionId) ?? 0) + 1)
    try {
      await this.ctx.sessionController.prompt(
        {
          requestId: randomUUID(),
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text }],
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        },
        controller.signal,
      )
      if (busy) await this.#send(api, chatId, '⏳ Ход уже выполняется — текст встал в очередь.')
    } catch (error) {
      const pending = (this.prompts.get(sessionId) ?? 1) - 1
      if (pending > 0) this.prompts.set(sessionId, pending)
      else this.prompts.delete(sessionId)
      await this.#send(api, chatId, `⚠️ Не удалось отправить: ${describe(error)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Whether a session has a turn in flight.
   * @param {string} sessionId Session identity.
   * @returns {Promise<boolean>} Live running flag; false when it cannot be read.
   */
  async #isRunning(sessionId) {
    try {
      const state = await this.ctx.sessionController.state({ sessionId }, this.abort.signal)
      return state?.running === true
    } catch {
      return false
    }
  }

  /**
   * Mirror one session event into the bound chat.
   * @param {any} session Emitting session.
   * @param {any} event Committed event.
   */
  #onSessionEvent(session, event) {
    try {
      const chatId = this.state.chatForSession(session.id)
      if (!chatId || !event || typeof event !== 'object') return
      const data = event.data && typeof event.data === 'object' ? event.data : {}
      const turn = Number.isSafeInteger(data.turn) ? data.turn : 0
      const key = `${session.id}#${turn}`
      switch (event.type) {
        case 'turn/start': {
          const pending = this.prompts.get(session.id) ?? 0
          const fromTelegram = pending > 0
          if (fromTelegram) {
            if (pending === 1) this.prompts.delete(session.id)
            else this.prompts.set(session.id, pending - 1)
          }
          if (!fromTelegram && !this.config.mirrorDesktopTurns) return
          this.turns.set(key, {
            chatId: String(chatId),
            sessionId: session.id,
            turn,
            finalText: '',
            tools: 0,
            lastTool: '',
            startedAt: Date.now(),
            progressId: null,
            progressPending: false,
            progressAt: 0,
            closed: false,
            fromTelegram,
          })
          return
        }
        case 'assistant/message': {
          const state = this.turns.get(key)
          if (!state) return
          // Steps that call tools describe what they are about to do; only the
          // message without tool calls is the answer the chat asked for.
          const text = fmt.answerOf(data.message)
          if (text !== '') state.finalText = text
          return
        }
        case 'tool/call': {
          const state = this.turns.get(key)
          if (state) this.#noteTool(state, String(data.name ?? 'tool'))
          return
        }
        case 'turn/end': {
          void this.#finishTurn(key, data.reason)
          return
        }
        default:
          return
      }
    } catch (error) {
      this.#log('warn', `session event failed: ${describe(error)}`)
    }
  }

  /**
   * Refresh the small "current tool" message of a running turn.
   * @param {any} state Turn delivery state.
   * @param {string} name Tool name.
   */
  #noteTool(state, name) {
    const api = this.api
    if (!api) return
    state.tools = (state.tools ?? 0) + 1
    state.lastTool = String(name ?? '')
    // Counting and the elapsed clock tell a stalled turn from a busy one, which
    // a bare tool name cannot.
    const text = fmt.progressLabel(state.tools, state.lastTool, (Date.now() - (state.startedAt ?? Date.now())) / 1000)
    const now = Date.now()
    if (state.progressId === null) {
      if (state.progressPending) return
      state.progressPending = true
      state.progressAt = now
      api
        .sendMessage(state.chatId, text)
        .then((message) => {
          // The turn may have ended while this message was in flight; a
          // progress line outliving its turn would stay in the chat forever.
          if (state.closed) {
            api.deleteMessage(state.chatId, message.message_id).catch(() => {})
            return
          }
          state.progressId = message.message_id
        })
        .catch(() => {})
      return
    }
    // Telegram rate-limits edits per chat; one refresh per few seconds is enough
    // for a progress line and leaves room for the answer that follows.
    if (now - state.progressAt < 2500) return
    state.progressAt = now
    api.editMessageText(state.chatId, state.progressId, text).catch(() => {})
  }

  /**
   * Deliver the answer of a finished turn and drop its transient state.
   * @param {string} key Turn key.
   * @param {any} reason Turn end reason.
   */
  async #finishTurn(key, reason) {
    const state = this.turns.get(key)
    if (!state) return
    state.closed = true
    this.turns.delete(key)
    const api = this.api
    if (!api) return
    if (state.progressId !== null) {
      api.deleteMessage(state.chatId, state.progressId).catch(() => {})
    }
    const text = String(state.finalText ?? '').trim()
    const keyboard = { reply_markup: ANSWER_MENU }
    if (text !== '') {
      await this.#sendLong(api, state.chatId, text, keyboard)
      return
    }
    const label = fmt.turnEndLabel(reason)
    if (label !== '') {
      await this.#send(api, state.chatId, label, keyboard)
      return
    }
    if (state.fromTelegram) await this.#send(api, state.chatId, '✅ Готово, но текстового ответа нет.', keyboard)
  }

  /** Refresh the typing indicator for every chat with a running turn. */
  #pokeTyping() {
    const api = this.api
    if (!api) return
    const chats = new Set()
    const now = Date.now()
    for (const [key, state] of this.turns) {
      // A missed turn/end (a restart mid-turn, a lost event) would otherwise
      // keep the typing indicator alive forever.
      if (now - (state.startedAt ?? now) > 2 * 60 * 60 * 1000) {
        this.turns.delete(key)
        continue
      }
      chats.add(state.chatId)
    }
    for (const chatId of chats) api.sendChatAction(chatId).catch(() => {})
  }

  /**
   * Turn one approval request into an inline keyboard decision.
   * @param {any} request Approval request event.
   * @param {() => Promise<string>} next Delegation.
   * @returns {Promise<string>} Approval outcome.
   */
  #onApproval(request, next) {
    const agentId = request?.agent?.session?.id ?? request?.agent?.id
    const chatId = agentId ? this.state.chatForSession(agentId) : undefined
    this.#trace('approval', {
      agent: agentId ? String(agentId) : null,
      chat: chatId ? String(chatId) : null,
      api: this.api !== null,
      tool: request?.toolName ?? null,
    })
    if (!chatId || !this.api || !this.#isAllowed(chatId)) return next()
    return this.#askApproval(String(chatId), request, next)
  }

  /**
   * Ask one chat to allow or reject a tool action.
   * @param {string} chatId Target chat.
   * @param {any} request Approval request.
   * @param {() => Promise<string>} next Delegation when the card cannot be sent.
   * @returns {Promise<string>} Approval outcome.
   */
  async #askApproval(chatId, request, next) {
    const api = this.api
    if (!api) return next()
    const token = randomUUID().slice(0, 8)
    const reason = typeof request.reason === 'string' && request.reason !== ''
      ? `\n\nПричина: ${fmt.truncate(request.reason, 500)}`
      : ''
    let message
    try {
      message = await api.sendMessage(chatId, `🔐 Нужно подтверждение\n\nИнструмент: ${request.toolName}${reason}`, {
        reply_markup: {
          inline_keyboard: [[
            { text: '✅ Разрешить', callback_data: `ap:${token}:y` },
            { text: '⛔ Отклонить', callback_data: `ap:${token}:n` },
          ]],
        },
      })
    } catch (error) {
      // Claim the request only after the card exists: an unreachable Telegram
      // must not turn into a silent denial the desktop could still authorise.
      this.#log('warn', `approval prompt failed: ${describe(error)}`)
      this.#trace('approval-send-failed', { error: describe(error).slice(0, 160) })
      return next()
    }
    const timeoutMs = Math.max(1, Number(this.config.approvalTimeoutMinutes) || 15) * 60000
    return new Promise((resolve) => {
      let settled = false
      const entry = {
        chatId,
        messageId: message.message_id,
        toolName: request.toolName,
        settle: (outcome) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          request.signal?.removeEventListener?.('abort', onAbort)
          this.approvals.delete(token)
          resolve(outcome)
        },
      }
      const onAbort = () => entry.settle('cancelled')
      const timer = setTimeout(() => entry.settle('unavailable'), timeoutMs)
      timer.unref?.()
      request.signal?.addEventListener?.('abort', onAbort, { once: true })
      this.approvals.set(token, entry)
    })
  }

  /**
   * Turn one structured user-question request into chat messages.
   * @param {any} request User-question request event.
   * @param {() => Promise<any>} next Delegation.
   * @returns {Promise<any>} Answer batch.
   */
  #onQuestion(request, next) {
    // The live Session is the authoritative identity: the SDK bridge resolves a
    // question the same way, so an `id` that differs cannot lose the chat.
    const agentId = request?.agent?.session?.id ?? request?.agent?.id
    const chatId = agentId ? this.state.chatForSession(agentId) : undefined
    this.#trace('question', {
      agent: agentId ? String(agentId) : null,
      chat: chatId ? String(chatId) : null,
      api: this.api !== null,
      allowed: chatId ? this.#isAllowed(chatId) : false,
      questions: Array.isArray(request?.questions) ? request.questions.length : 0,
    })
    if (!chatId || !this.api || !this.#isAllowed(chatId)) return next()
    return this.#askQuestions(String(chatId), request, next)
  }

  /**
   * Record one diagnostic decision without letting it grow without bound.
   * @param {string} event Short event name.
   * @param {Record<string, any>} [data] Facts about the decision.
   */
  #trace(event, data = {}) {
    const entry = { at: Date.now(), event, ...data }
    this.trace.push(entry)
    if (this.trace.length > 24) this.trace.splice(0, this.trace.length - 24)
    this.#writeLog('info', `trace ${JSON.stringify(entry)}`)
  }

  /**
   * Ask every question of one request, in order.
   * @param {string} chatId Target chat.
   * @param {any} request User-question request.
   * @returns {Promise<{ answers: any[] }>} Answer batch.
   */
  async #askQuestions(chatId, request, next) {
    const answers = []
    const questions = Array.isArray(request.questions) ? request.questions : []
    for (const question of questions) {
      if (request.signal?.aborted) break
      try {
        const answer = await this.#askOne(chatId, question, request.signal)
        if (answer === null) {
          // Nothing reached the chat: an unreachable Telegram must not swallow a
          // question the desktop can still answer.
          if (answers.length === 0) {
            this.#trace('question-delegated', { chat: chatId, reason: 'not delivered' })
            return next()
          }
          break
        }
        if (answer) answers.push(answer)
      } catch (error) {
        this.#log('warn', `question failed: ${describe(error)}`)
        if (answers.length === 0) return next()
        break
      }
    }
    return { answers }
  }

  /**
   * Ask one question, as buttons when it has options, as text otherwise.
   * @param {string} chatId Target chat.
   * @param {any} question Question item.
   * @param {AbortSignal | undefined} signal Cancellation.
   * @returns {Promise<{ id: string, selected: string[], custom?: string } | null>} One answer.
   */
  async #askOne(chatId, question, signal) {
    const api = this.api
    if (!api) return null
    if (signal?.aborted) return null
    const options = Array.isArray(question.options) ? question.options : []
    const head = []
    if (question.header) head.push(`📌 ${question.header}`)
    head.push(`❓ ${question.question}`)
    if (question.detail) head.push('', fmt.truncate(question.detail, 2500))
    const intro = head.join('\n')
    if (options.length === 0) {
      // A question without options is still a card: if it cannot be delivered,
      // give the request back instead of waiting for an answer nobody saw.
      try {
        await api.sendMessage(chatId, `${intro}\n\nОтветьте текстом или /skip.`)
      } catch (error) {
        this.#trace('question-send-failed', { error: describe(error).slice(0, 160) })
        return null
      }
      const text = await this.#waitText(chatId, signal)
      if (text === null || text === '') return { id: question.id, selected: [] }
      return { id: question.id, selected: [], custom: text }
    }
    const token = `q${++this.questionSeq}`
    const multi = question.multiSelect === true
    const hint = multi ? '\n\nМожно выбрать несколько, затем «Готово».' : ''
    const answer = await new Promise((resolve) => {
      let settled = false
      // A question nobody answers must not hang the turn forever; the desktop
      // can still take it because the request is delegated on an empty answer.
      const timer = setTimeout(() => {
        this.#trace('question-timeout', { chat: chatId })
        entry.finish(null)
        void this.#send(api, chatId, '⏱ Не дождался ответа — вопрос пропущен.')
      }, QUESTION_TIMEOUT_MS)
      timer.unref?.()
      const entry = {
        chatId,
        question,
        multi,
        token,
        selected: new Set(),
        messageId: null,
        finish: (value) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener?.('abort', onAbort)
          this.questions.delete(token)
          resolve(value)
        },
      }
      const onAbort = () => entry.finish(null)
      signal?.addEventListener?.('abort', onAbort, { once: true })
      this.questions.set(token, entry)
      api
        .sendMessage(chatId, `${intro}${hint}`, { reply_markup: this.#questionKeyboard(entry) })
        .then((message) => {
          entry.messageId = message.message_id
          this.#trace('question-sent', { messageId: message.message_id })
        })
        .catch((error) => {
          this.#trace('question-send-failed', { error: describe(error).slice(0, 160) })
          entry.finish(null)
        })
    })
    if (!answer) return null
    if (answer.kind === 'custom') {
      const text = await this.#waitText(chatId, signal)
      if (text === null || text === '') return { id: question.id, selected: answer.selected ?? [] }
      return { id: question.id, selected: answer.selected ?? [], custom: text }
    }
    return { id: question.id, selected: answer.selected }
  }

  /**
   * Build the inline keyboard of one open question.
   * @param {any} entry Pending question entry.
   * @returns {{ inline_keyboard: any[][] }} Telegram reply markup.
   */
  #questionKeyboard(entry) {
    const options = Array.isArray(entry.question.options) ? entry.question.options : []
    const rows = options.map((option, index) => {
      const checked = entry.selected.has(option.label)
      const text = `${checked ? '✅ ' : ''}${fmt.truncate(option.label, 55)}`
      return [{ text, callback_data: `q:${entry.token}:${index}` }]
    })
    if (entry.multi) rows.push([{ text: '✔️ Готово', callback_data: `q:${entry.token}:done` }])
    rows.push([{ text: '✏️ Свой ответ', callback_data: `q:${entry.token}:text` }])
    return { inline_keyboard: rows }
  }

  /**
   * Route one inline-keyboard callback.
   * @param {Telegram} api Client.
   * @param {any} query Callback query.
   */
  async #onCallback(api, query) {
    const chatId = query?.message?.chat?.id
    if (chatId === undefined) return
    if (!this.#isAllowed(chatId)) {
      // An unanswered callback keeps the client spinning on the button.
      await api.answerCallbackQuery(query.id, 'Этот чат не подключён').catch(() => {})
      return
    }
    const data = typeof query.data === 'string' ? query.data : ''
    const [prefix, token, action] = data.split(':')
    if (prefix === 'c') {
      await api.answerCallbackQuery(query.id).catch(() => {})
      switch (token) {
        case 'new':
          return this.#createSession(api, chatId, '')
        case 'sessions':
          return this.#listSessions(api, chatId, '')
        case 'status':
          return this.#status(api, chatId)
        case 'stop':
          return this.#stop(api, chatId)
        case 'model':
          return this.#model(api, chatId, '')
        case 'goal':
          return this.#goal(api, chatId, '')
        case 'help':
          return this.#send(api, chatId, HELP, { reply_markup: BACK_TO_MENU })
        case 'menu':
        default:
          return this.#send(api, chatId, MENU_TEXT, { reply_markup: MENU })
      }
    }
    if (prefix === 'o') {
      // The whole id travels in callback_data, so opening cannot drift with a
      // list that changed since it was rendered.
      const sessionId = data.slice(2).trim()
      if (sessionId === '') {
        await api.answerCallbackQuery(query.id, 'Нет данных о сессии').catch(() => {})
        return undefined
      }
      await api.answerCallbackQuery(query.id, 'Открываю…').catch(() => {})
      const messageId = query.message?.message_id
      if (messageId !== undefined) {
        api.editMessageReplyMarkup(chatId, messageId, { inline_keyboard: [] }).catch(() => {})
      }
      return this.#openSession(api, chatId, sessionId)
    }
    if (prefix === 'ap') {
      const entry = this.approvals.get(token)
      if (!entry) {
        await api.answerCallbackQuery(query.id, 'Запрос уже неактуален').catch(() => {})
        return
      }
      // The decision belongs to the chat the prompt was sent to; a callback
      // replayed from another allowlisted chat must not settle it.
      if (String(entry.chatId) !== String(chatId)) {
        await api.answerCallbackQuery(query.id, 'Это подтверждение из другого чата').catch(() => {})
        return
      }
      const allowed = action === 'y'
      entry.settle(allowed ? 'allowed-once' : 'rejected')
      await api.answerCallbackQuery(query.id, allowed ? 'Разрешено' : 'Отклонено').catch(() => {})
      api
        .editMessageText(entry.chatId, entry.messageId, `${allowed ? '✅ Разрешено' : '⛔ Отклонено'}: ${entry.toolName}`)
        .catch(() => {})
      return
    }
    if (prefix === 'q') {
      const entry = this.questions.get(token)
      if (!entry) {
        await api.answerCallbackQuery(query.id, 'Вопрос уже закрыт').catch(() => {})
        return
      }
      if (String(entry.chatId) !== String(chatId)) {
        await api.answerCallbackQuery(query.id, 'Этот вопрос из другого чата').catch(() => {})
        return
      }
      if (action === 'done') {
        entry.finish({ kind: 'selected', selected: [...entry.selected] })
        await api.answerCallbackQuery(query.id, 'Ответ отправлен').catch(() => {})
        return
      }
      if (action === 'text') {
        entry.finish({ kind: 'custom', selected: [...entry.selected] })
        await api.answerCallbackQuery(query.id, 'Напишите ответ сообщением').catch(() => {})
        return
      }
      const index = Number.parseInt(action, 10)
      const option = (entry.question.options ?? [])[index]
      if (!option || typeof option.label !== 'string') {
        await api.answerCallbackQuery(query.id, 'Нет такого варианта').catch(() => {})
        return
      }
      if (entry.multi) {
        if (entry.selected.has(option.label)) entry.selected.delete(option.label)
        else entry.selected.add(option.label)
        await api.answerCallbackQuery(query.id, entry.selected.has(option.label) ? 'Выбрано' : 'Снято').catch(() => {})
        if (entry.messageId !== null) {
          api.editMessageReplyMarkup(entry.chatId, entry.messageId, this.#questionKeyboard(entry)).catch(() => {})
        }
        return
      }
      entry.finish({ kind: 'selected', selected: [option.label] })
      await api.answerCallbackQuery(query.id, 'Ответ отправлен').catch(() => {})
      if (entry.messageId !== null) {
        api
          .editMessageText(entry.chatId, entry.messageId, `❓ ${entry.question.question}\n\n✅ ${option.label}`)
          .catch(() => {})
      }
    }
  }

  /**
   * Wait for the next plain text message in a chat.
   * @param {string} chatId Target chat.
   * @param {AbortSignal | undefined} signal Cancellation.
   * @returns {Promise<string | null>} Answer text, or null when skipped.
   */
  #waitText(chatId, signal) {
    // One pending text answer per chat: a second waiter would silently replace
    // the first and leave its question unanswered forever.
    if (this.answerWaiters.has(chatId)) {
      this.#trace('wait-text-busy', { chat: chatId })
      return Promise.resolve(null)
    }
    return new Promise((resolve) => {
      let settled = false
      const entry = {
        resolve: (value) => {
          if (settled) return
          settled = true
          signal?.removeEventListener?.('abort', onAbort)
          if (this.answerWaiters.get(chatId) === entry) this.answerWaiters.delete(chatId)
          resolve(typeof value === 'string' ? value.trim() : null)
        },
      }
      const onAbort = () => entry.resolve(null)
      signal?.addEventListener?.('abort', onAbort, { once: true })
      this.answerWaiters.set(chatId, entry)
    })
  }

  /**
   * Send one message, logging rather than throwing on failure.
   * @param {Telegram} api Client.
   * @param {string} chatId Target chat.
   * @param {string} text Message text.
   */
  async #send(api, chatId, text, extra = {}) {
    try {
      return await api.sendMessage(chatId, text, extra)
    } catch (error) {
      this.#log('warn', `send failed: ${describe(error)}`)
      return undefined
    }
  }

  /**
   * Send text that may exceed one Telegram message, formatted as Telegram HTML
   * when the plugin is configured for it.
   * @param {Telegram} api Client.
   * @param {string} chatId Target chat.
   * @param {string} text Message text.
   * @param {Record<string, any>} [extra] Extra fields for the first message, such as a keyboard.
   */
  async #sendLong(api, chatId, text, extra = {}) {
    const limit = Math.min(TELEGRAM_LIMIT - 96, Math.max(500, Number(this.config.chunkChars) || 3800))
    const markdown = this.config.formatMarkdown !== false
    // Escaping widens the text, so the planner keeps every rendered chunk
    // inside one message whatever characters the answer contains.
    const chunks = markdown
      ? fitChunks(text, Math.floor(limit * 0.8), TELEGRAM_LIMIT - 96)
      : fmt.splitText(text, limit)
    for (let index = 0; index < chunks.length; index += 1) {
      // The keyboard rides the last part: after reading, the buttons are right
      // there instead of scrolled away above the answer.
      const tail = index === chunks.length - 1 ? extra : {}
      if (markdown) await this.#sendFormatted(api, chatId, chunks[index], tail)
      else await this.#send(api, chatId, chunks[index], tail)
    }
  }

  /**
   * Send one chunk as Telegram HTML, falling back to plain text when Telegram
   * refuses the markup or the escaped chunk would not fit.
   * @param {Telegram} api Client.
   * @param {string} chatId Target chat.
   * @param {string} chunk Source Markdown chunk.
   * @param {Record<string, any>} [extra] Extra fields, such as a keyboard.
   */
  async #sendFormatted(api, chatId, chunk, extra = {}) {
    const html = toTelegramHtml(chunk)
    if (html === '') return
    if (html.length > TELEGRAM_LIMIT - 96) {
      // Defensive only: fitChunks bounds every chunk it returns.
      await this.#send(api, chatId, fmt.truncate(chunk, TELEGRAM_LIMIT - 200), extra)
      return
    }
    try {
      await api.sendMessage(chatId, html, { parse_mode: 'HTML', ...extra })
      return
    } catch (error) {
      // A 400 means Telegram rejected the markup itself; anything else is a
      // transport problem that plain text will not fix either.
      if (!(error instanceof TelegramError) || error.status !== 400) {
        this.#log('warn', `send failed: ${describe(error)}`)
        return
      }
      this.#log('warn', `markup rejected, sending plain text: ${describe(error)}`)
    }
    await this.#send(api, chatId, chunk, extra)
  }

  /**
   * Log one canonical line.
   * @param {'info' | 'warn' | 'error'} level Severity.
   * @param {string} message Text.
   */
  #log(level, message) {
    const line = `[telegram-bridge] ${message}`
    try {
      const logger = this.ctx.logger
      const write = logger && typeof logger[level] === 'function' ? logger[level] : undefined
      if (write) write.call(logger, line)
      else console.log(line)
    } catch {
      console.log(line)
    }
    this.#writeLog(level, line)
  }

  /**
   * Append one line to the plugin's own log file.
   *
   * The Host logger is not reachable from outside the application, and after a
   * reload several bridge instances may coexist: one answers while another
   * serves the settings route. A file keeps what every instance saw.
   * @param {string} level Severity.
   * @param {string} line Message.
   */
  #writeLog(level, line) {
    try {
      const directory = path.dirname(this.state.file)
      mkdirSync(directory, { recursive: true })
      const file = path.join(directory, 'bridge.log')
      try {
        if (statSync(file).size > 512 * 1024) renameSync(file, `${file}.1`)
      } catch {
        // The file does not exist yet.
      }
      appendFileSync(file, `${new Date().toISOString()} ${level} ${line}\n`, 'utf8')
    } catch {
      // Diagnostics must never break delivery.
    }
  }
}

/**
 * Sleep for a bounded time, waking early when the bridge unloads.
 * @param {number} ms Duration.
 * @param {AbortSignal} signal Cancellation.
 * @returns {Promise<void>}
 */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Start the bridge for one plugin activation.
 * @param {any} ctx Plugin context.
 * @param {Record<string, any>} config Validated configuration.
 * @returns {() => void} Teardown.
 */
export function apply(ctx, config) {
  return ctx.effect(() => {
    const bridge = new Bridge(ctx, config)
    return bridge.start()
  })
}
