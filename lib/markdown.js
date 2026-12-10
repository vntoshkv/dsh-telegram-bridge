/**
 * Markdown to Telegram HTML.
 *
 * Answers are delivered with `parse_mode: 'HTML'` so fenced code, inline code,
 * bold text, links and quotes survive the trip to the phone. Telegram accepts
 * only a small HTML subset, so the conversion escapes every source character
 * and then re-introduces just the tags that subset allows; anything the model
 * writes that looks like HTML is escaped and shown literally.
 *
 * The conversion runs on one chunk at a time, which keeps every emitted tag
 * balanced inside its own message.
 *
 * @module telegram-bridge/lib/markdown
 */

import { splitText } from './format.js'

/** Placeholder that stands in for an extracted inline code span. */
const CODE_SLOT = /\u0000(\d+)\u0000/g

/**
 * Escape the three characters Telegram HTML treats specially.
 * @param {unknown} value Source text.
 * @returns {string} Escaped text.
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Replace inline code spans with numbered placeholders so the inline
 * formatter cannot touch their contents.
 * @param {string} text One raw line.
 * @param {string[]} codes Collected, already escaped code bodies.
 * @returns {string} Line with placeholders.
 */
function detachCodeSpans(text, codes) {
  let out = ''
  let index = 0
  while (index < text.length) {
    if (text[index] !== '`') {
      out += text[index]
      index += 1
      continue
    }
    let ticks = 1
    while (text[index + ticks] === '`') ticks += 1
    const fence = '`'.repeat(ticks)
    const end = text.indexOf(fence, index + ticks)
    if (end === -1) {
      out += text.slice(index, index + ticks)
      index += ticks
      continue
    }
    const body = text.slice(index + ticks, end)
    if (body.trim() === '') {
      out += text.slice(index, end + ticks)
      index = end + ticks
      continue
    }
    const id = codes.push(escapeHtml(body)) - 1
    out += `\u0000${id}\u0000`
    index = end + ticks
  }
  return out
}

/**
 * Inline constructs, applied to already escaped text: links, bold, strike,
 * and italics. Underscore emphasis is refused inside words so `snake_case`
 * stays intact.
 */
const INLINE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^\n]+?)\*\*|__([^\n]+?)__|~~([^\n]+?)~~|(?<![\w*])\*([^*\n]+)\*(?!\w)|(?<![\w_])_([^_\n]+)_(?!\w)/g

/** How deep emphasis may nest; deeper markers stay literal. */
const MAX_INLINE_DEPTH = 3

/**
 * Apply inline Markdown to one escaped line.
 * @param {string} text Escaped line.
 * @param {number} [depth] Nesting level of the call.
 * @returns {string} Line with Telegram tags.
 */
function formatInline(text, depth = 0) {
  const inner = (value) => (depth >= MAX_INLINE_DEPTH ? value : formatInline(value, depth + 1))
  return text.replace(
    INLINE,
    (match, linkText, href, boldStars, boldUnderscores, strike, italicStars, italicUnderscores) => {
      if (linkText !== undefined) return `<a href="${href}">${inner(linkText)}</a>`
      if (boldStars !== undefined) return `<b>${inner(boldStars)}</b>`
      if (boldUnderscores !== undefined) return `<b>${inner(boldUnderscores)}</b>`
      if (strike !== undefined) return `<s>${inner(strike)}</s>`
      if (italicStars !== undefined) return `<i>${inner(italicStars)}</i>`
      if (italicUnderscores !== undefined) return `<i>${inner(italicUnderscores)}</i>`
      return match
    },
  )
}

/**
 * Render one line of Markdown as Telegram HTML.
 * @param {string} raw Raw line.
 * @param {string[]} codes Collected inline code bodies.
 * @returns {string} HTML line.
 */
function renderLine(raw, codes) {
  const detached = detachCodeSpans(raw, codes)
  const formatted = formatInline(escapeHtml(detached))
  return formatted.replace(CODE_SLOT, (match, id) => `<code>${codes[Number(id)] ?? ''}</code>`)
}

/**
 * Render one line that may be a list item, used inside quotes as well as at the
 * top level.
 * @param {string} raw Raw line.
 * @param {string[]} codes Collected inline code bodies.
 * @returns {string} HTML line.
 */
function renderListItem(raw, codes) {
  const bullet = /^(\s*)[-*+][ \t]+(.*)$/.exec(raw)
  if (bullet) return `${bullet[1]}• ${renderLine(bullet[2], codes)}`
  const ordered = /^(\s*)(\d{1,3})[.)][ \t]+(.*)$/.exec(raw)
  if (ordered) return `${ordered[1]}${ordered[2]}. ${renderLine(ordered[3], codes)}`
  return renderLine(raw, codes)
}

/**
 * Convert one Markdown document into the HTML subset Telegram accepts.
 * @param {unknown} markdown Source Markdown.
 * @returns {string} Telegram-ready HTML, or an empty string for empty input.
 */
export function toTelegramHtml(markdown) {
  const text = String(markdown ?? '').replace(/\r\n?/g, '\n')
  if (text.trim() === '') return ''
  const lines = text.split('\n')
  /** @type {string[]} */
  const codes = []
  /** @type {string[]} */
  const out = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w+.#-]{0,24})[ \t]*$/.exec(line)
    if (fence) {
      const mark = fence[1][0]
      const size = fence[1].length
      const closing = new RegExp(`^ {0,3}${mark === '`' ? '`' : '~'}{${size},}[ \\t]*$`)
      /** @type {string[]} */
      const body = []
      index += 1
      while (index < lines.length) {
        if (closing.test(lines[index])) {
          index += 1
          break
        }
        body.push(lines[index])
        index += 1
      }
      const language = fence[2]
      const className = /^[a-z0-9+#._-]{1,20}$/i.test(language) ? ` class="language-${language.toLowerCase()}"` : ''
      out.push(`<pre><code${className}>${escapeHtml(body.join('\n'))}</code></pre>`)
      continue
    }
    const heading = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line)
    if (heading) {
      out.push(`<b>${renderLine(heading[1], codes)}</b>`)
      index += 1
      continue
    }
    if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) {
      out.push('──────────')
      index += 1
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      /** @type {string[]} */
      const body = []
      while (index < lines.length && /^ {0,3}>/.test(lines[index])) {
        body.push(renderListItem(lines[index].replace(/^ {0,3}>[ \t]?/, ''), codes))
        index += 1
      }
      out.push(`<blockquote>${body.join('\n')}</blockquote>`)
      continue
    }
    const bullet = /^(\s*)[-*+][ \t]+(.*)$/.exec(line)
    if (bullet) {
      out.push(`${bullet[1]}• ${renderLine(bullet[2], codes)}`)
      index += 1
      continue
    }
    const ordered = /^(\s*)(\d{1,3})[.)][ \t]+(.*)$/.exec(line)
    if (ordered) {
      out.push(`${ordered[1]}${ordered[2]}. ${renderLine(ordered[3], codes)}`)
      index += 1
      continue
    }
    out.push(renderLine(line, codes))
    index += 1
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Split a document into source chunks whose HTML rendering fits one message.
 *
 * Escaping widens text (every `&` becomes `&amp;`), so a chunk that fits as
 * plain text can overflow as HTML. An oversized chunk is re-split from the
 * source with a smaller budget; the budget shrinks geometrically and any chunk
 * of at most `maxHtml / 5` characters always fits, because no character grows
 * more than fivefold. That bound makes the recursion terminate.
 * @param {unknown} markdown Source Markdown.
 * @param {number} limit Source-side budget of the first attempt.
 * @param {number} [maxHtml] Ceiling of one rendered message.
 * @returns {string[]} Source chunks in delivery order.
 */
export function fitChunks(markdown, limit, maxHtml = 4000) {
  const text = String(markdown ?? '')
  const out = []
  const walk = (chunk, budget) => {
    if (chunk.trim() === '') return
    if (toTelegramHtml(chunk).length <= maxHtml) {
      out.push(chunk)
      return
    }
    const narrower = Math.floor(Math.min(chunk.length, budget) * 0.6)
    if (chunk.length <= Math.ceil(maxHtml / 5) || narrower < 200) {
      out.push(chunk)
      return
    }
    for (const part of splitText(chunk, narrower)) walk(part, narrower)
  }
  for (const chunk of splitText(text, limit)) walk(chunk, limit)
  return out
}

/**
 * Prefer the formatted answer, but never lose it: on any conversion problem the
 * caller falls back to the plain text it started from.
 * @param {unknown} markdown Source Markdown.
 * @returns {{ html: string, plain: string }} Both renderings.
 */
export function render(markdown) {
  const plain = String(markdown ?? '')
  let html = ''
  try {
    html = toTelegramHtml(plain)
  } catch {
    html = ''
  }
  return { html, plain }
}
