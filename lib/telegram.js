/**
 * Minimal, dependency-free Telegram Bot API client.
 *
 * Only the handful of methods this plugin needs are wrapped. All calls are
 * plain HTTPS POSTs with a JSON body, which keeps the plugin installable in a
 * profile that has no additional packages.
 *
 * @module telegram-bridge/lib/telegram
 */

import { requestText } from './http.js'

const API = 'https://api.telegram.org'

/** One failed Bot API call. */
export class TelegramError extends Error {
  /**
   * @param {string} method Bot API method name.
   * @param {number} status HTTP status code.
   * @param {string} description Telegram's human-readable description.
   * @param {Record<string, unknown> | undefined} parameters Telegram's error parameters.
   */
  constructor(method, status, description, parameters) {
    super(`${method}: ${description || `HTTP ${status}`}`)
    this.name = 'TelegramError'
    this.method = method
    this.status = status
    this.description = description
    this.parameters = parameters
  }

  /** Seconds Telegram asks the caller to wait before retrying, when supplied. */
  get retryAfter() {
    const value = this.parameters && this.parameters.retry_after
    return typeof value === 'number' ? value : undefined
  }
}

/** Bot API client bound to one token and one cancellation signal. */
export class Telegram {
  /**
   * @param {string} token Bot token.
   * @param {{ signal?: AbortSignal, proxy?: string }} [options] Cancellation and an optional proxy URL.
   */
  constructor(token, options = {}) {
    this.token = token
    this.signal = options.signal
    this.proxy = options.proxy
  }

  /**
   * Call one Bot API method.
   * @param {string} method Method name.
   * @param {Record<string, unknown>} [payload] JSON body.
   * @returns {Promise<any>} The `result` field of a successful response.
   */
  async call(method, payload = {}) {
    const url = `${API}/bot${this.token}/${method}`
    // A long poll holds the connection open for its own window; every other
    // call is a short request.
    const timeoutMs = method === 'getUpdates' ? (Number(payload.timeout) + 30) * 1000 : 30000
    const response = await requestText({
      url,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      proxy: this.proxy,
      signal: this.signal,
      timeoutMs,
    })
    const body = response.text
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch {
      throw new TelegramError(method, response.status, body.slice(0, 200).replace(/\s+/g, ' '))
    }
    if (!parsed || parsed.ok !== true) {
      const description = parsed && typeof parsed.description === 'string' ? parsed.description : ''
      throw new TelegramError(method, response.status, description, parsed?.parameters)
    }
    return parsed.result
  }

  /** Identity of the bot, useful as a startup check. */
  getMe() {
    return this.call('getMe')
  }

  /**
   * Long-poll pending updates.
   * @param {number} offset First update id to return.
   * @param {number} timeoutSeconds Server-side long-poll window.
   * @returns {Promise<any[]>} Ordered updates.
   */
  getUpdates(offset, timeoutSeconds) {
    return this.call('getUpdates', {
      offset,
      timeout: timeoutSeconds,
      allowed_updates: ['message', 'callback_query'],
    })
  }

  /**
   * Send one text message.
   * @param {number} chatId Target chat.
   * @param {string} text Message text.
   * @param {Record<string, unknown>} [extra] Additional `sendMessage` fields.
   */
  sendMessage(chatId, text, extra = {}) {
    return this.call('sendMessage', {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
      ...extra,
    })
  }

  /**
   * Replace the text of a message this bot sent.
   * @param {number} chatId Target chat.
   * @param {number} messageId Message to edit.
   * @param {string} text New text.
   * @param {Record<string, unknown>} [extra] Additional `editMessageText` fields.
   */
  editMessageText(chatId, messageId, text, extra = {}) {
    return this.call('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      disable_web_page_preview: true,
      ...extra,
    })
  }

  /**
   * Replace only the inline keyboard of a message.
   * @param {number} chatId Target chat.
   * @param {number} messageId Message to edit.
   * @param {{ inline_keyboard: any[][] }} markup New reply markup.
   */
  editMessageReplyMarkup(chatId, messageId, markup) {
    return this.call('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: markup,
    })
  }

  /**
   * Delete a message this bot sent.
   * @param {number} chatId Target chat.
   * @param {number} messageId Message to delete.
   */
  deleteMessage(chatId, messageId) {
    return this.call('deleteMessage', { chat_id: chatId, message_id: messageId })
  }

  /**
   * Close an inline-keyboard callback.
   * @param {string} callbackQueryId Callback query id.
   * @param {string} [text] Short confirmation shown to the user.
   */
  answerCallbackQuery(callbackQueryId, text) {
    return this.call('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      ...(text ? { text } : {}),
    })
  }

  /**
   * Show one chat action, such as a typing indicator.
   * @param {number} chatId Target chat.
   * @param {string} [action] Bot API action name.
   */
  sendChatAction(chatId, action = 'typing') {
    return this.call('sendChatAction', { chat_id: chatId, action })
  }
}
