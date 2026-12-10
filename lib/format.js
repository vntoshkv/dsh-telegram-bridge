/**
 * Text helpers for the Telegram bridge: model-message extraction, message
 * splitting, and compact human labels.
 *
 * Messages are sent as plain text, never with a Telegram `parse_mode`, so no
 * Markdown or HTML escaping can break a model answer at delivery time.
 *
 * @module telegram-bridge/lib/format
 */

/**
 * Concatenate the text parts of one model message.
 * @param {unknown} content Message content parts.
 * @returns {string} Joined non-empty text, or an empty string.
 */
export function textOfParts(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' && typeof part.text === 'string' && part.text.trim() !== '') parts.push(part.text)
  }
  return parts.join('\n\n').trim()
}

/**
 * Whether one assistant message asks for tools.
 *
 * A model step that calls tools also carries its running commentary as text
 * blocks. That commentary is planning, not an answer, and it must not be
 * delivered as if it were the reply.
 * @param {{ content?: unknown } | undefined} message Assistant message.
 * @returns {boolean} Whether any block is a tool call.
 */
export function hasToolCall(message) {
  const content = message?.content
  if (!Array.isArray(content)) return false
  return content.some((part) => part && typeof part === 'object' && part.type === 'tool-call')
}

/**
 * Answer text of one assistant message, empty when the step only planned work.
 * @param {{ content?: unknown } | undefined} message Assistant message.
 * @returns {string} Visible answer text.
 */
export function answerOf(message) {
  return hasToolCall(message) ? '' : textOfParts(message?.content)
}

/**
 * Text of one `user/message` payload.
 * @param {{ content?: unknown } | undefined} message User message.
 * @returns {string} Visible prompt text.
 */
export function userText(message) {
  return textOfParts(message?.content)
}

/**
 * Cut text to a byte-bounded preview without splitting a surrogate pair.
 * @param {string} text Source text.
 * @param {number} max Maximum code units.
 * @returns {string} Shortened text.
 */
export function truncate(text, max = 400) {
  const value = String(text ?? '')
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

/**
 * Split text into Telegram-sized chunks at paragraph, line, or word breaks.
 * @param {string} text Source text.
 * @param {number} limit Maximum characters per chunk.
 * @returns {string[]} Ordered chunks.
 */
export function splitText(text, limit = 3800) {
  const value = String(text ?? '').trim()
  if (value === '') return []
  if (value.length <= limit) return [value]
  const chunks = []
  let rest = value
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    const breakAt = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '))
    const cut = breakAt > limit * 0.5 ? breakAt : limit
    chunks.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest !== '') chunks.push(rest)
  return chunks
}

/**
 * One-line label of a running turn: how many tools ran, the last one, and how
 * long the turn has been going.
 * @param {number} count Tools called so far in the turn.
 * @param {string} [name] Last tool name.
 * @param {number} [seconds] Turn duration in seconds.
 * @returns {string} Progress label.
 */
export function progressLabel(count, name, seconds) {
  const total = Number.isFinite(count) && count > 0 ? Math.round(count) : 0
  // Russian plural rules: 1 инструмент, 2-4 инструмента, 0 и 5+ инструментов,
  // while the teens (11-14) stay «инструментов».
  const tail = total % 100
  const digit = total % 10
  const noun = tail >= 11 && tail <= 14
    ? 'инструментов'
    : digit === 1
      ? 'инструмент'
      : digit >= 2 && digit <= 4
        ? 'инструмента'
        : 'инструментов'
  const tool = typeof name === 'string' && name !== '' ? ` · ${truncate(name, 40)}` : ''
  const clock = Number.isFinite(seconds) && seconds >= 5 ? ` · ${Math.round(seconds)} с` : ''
  return `⚙️ ${total} ${noun}${tool}${clock}`
}

/**
 * Render a timestamp as a compact relative age.
 * @param {number} time Epoch milliseconds.
 * @returns {string} Label such as `12 мин назад`.
 */
export function timeAgo(time) {
  const stamp = Number(time)
  if (!Number.isFinite(stamp) || stamp <= 0) return '—'
  const seconds = Math.max(0, Math.round((Date.now() - stamp) / 1000))
  if (seconds < 60) return 'только что'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} мин назад`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} ч назад`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days} дн назад`
  return new Date(stamp).toLocaleDateString('ru-RU')
}

/**
 * Shorten a session identity for display.
 * @param {string} id Session id.
 * @returns {string} First eight characters.
 */
export function shortId(id) {
  const value = String(id ?? '')
  // Session ids read `session-<uuid>`; the bare prefix would fill every label
  // and make /open by id impossible, so the code comes from the tail.
  const mark = value.indexOf('-')
  const tail = mark > 0 && value.slice(0, mark).toLowerCase() === 'session' ? value.slice(mark + 1) : value
  return tail.slice(0, 8)
}

/**
 * Title of a serialized session summary row.
 * @param {{ projections?: { values?: { title?: unknown } }, cwd?: string, sessionId?: string }} item Summary row.
 * @returns {string} Display title.
 */
export function titleOf(item) {
  const title = item?.projections?.values?.title
  if (typeof title === 'string' && title.trim() !== '') return title.trim()
  const cwd = typeof item?.cwd === 'string' ? item.cwd : ''
  if (cwd !== '') {
    const base = cwd.split(/[\\/]/).filter(Boolean).pop()
    if (base) return `${base} (без названия)`
  }
  return '(без названия)'
}

/**
 * One-line description of why a turn ended.
 * @param {{ kind?: string, error?: { message?: string } } | undefined} reason Turn end reason.
 * @returns {string} Label, or an empty string when a normal completion needs none.
 */
export function turnEndLabel(reason) {
  const kind = reason?.kind
  if (kind === 'error') {
    const message = reason?.error?.message
    return `⚠️ Ошибка: ${truncate(typeof message === 'string' ? message : 'неизвестно', 700)}`
  }
  if (kind === 'aborted') return '⏹ Остановлено.'
  if (kind === 'blocked') return '⛔ Ход заблокирован.'
  if (kind === 'max-tokens') return '✂️ Достигнут лимит вывода.'
  if (kind === 'interrupted') return '⏹ Ход прерван перезапуском.'
  return ''
}
