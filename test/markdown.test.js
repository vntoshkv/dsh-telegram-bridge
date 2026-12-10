import assert from 'node:assert/strict'
import test from 'node:test'
import { escapeHtml, fitChunks, render, toTelegramHtml } from '../lib/markdown.js'

/** Tags Telegram accepts in a formatted message. */
const ALLOWED = new Set(['b', 'i', 's', 'u', 'code', 'pre', 'a', 'blockquote', 'tg-spoiler'])

/**
 * Assert that a fragment is well formed: allowed tags only, correctly nested,
 * and no stray angle bracket left in the text.
 * @param {string} html Converted fragment.
 */
function assertWellFormed(html) {
  const stack = []
  const tags = /<\/?([a-z-]+)((?:\s+[a-z-]+="[^"]*")*)\s*>/g
  let last = 0
  let match
  while ((match = tags.exec(html)) !== null) {
    assert.ok(!html.slice(last, match.index).includes('<'), `stray "<" before ${match[0]}`)
    last = match.index + match[0].length
    const name = match[1]
    assert.ok(ALLOWED.has(name), `unexpected tag <${name}>`)
    if (match[0].startsWith('</')) assert.equal(stack.pop(), name, `unbalanced </${name}>`)
    else stack.push(name)
  }
  assert.ok(!html.slice(last).includes('<'), 'stray "<" after the last tag')
  assert.deepEqual(stack, [], 'every tag is closed')
}

test('escapes markup characters from the source', () => {
  assert.equal(escapeHtml('a < b & c > d'), 'a &lt; b &amp; c &gt; d')
  const html = toTelegramHtml('Тег <b>не должен</b> пройти & остаться')
  assert.equal(html, 'Тег &lt;b&gt;не должен&lt;/b&gt; пройти &amp; остаться')
  assertWellFormed(html)
})

test('renders inline bold, italics, strike and code', () => {
  assert.equal(toTelegramHtml('**жирный**'), '<b>жирный</b>')
  assert.equal(toTelegramHtml('*курсив*'), '<i>курсив</i>')
  assert.equal(toTelegramHtml('_курсив_'), '<i>курсив</i>')
  assert.equal(toTelegramHtml('~~зачёркнуто~~'), '<s>зачёркнуто</s>')
  assert.equal(toTelegramHtml('`npm test`'), '<code>npm test</code>')
})

test('keeps underscores inside words', () => {
  assert.equal(toTelegramHtml('snake_case_name'), 'snake_case_name')
})

test('renders fenced code with its language and escapes its body', () => {
  const html = toTelegramHtml('До\n```js\nconst a = 1 < 2 && 3 > 2;\n```\nПосле')
  assert.equal(html, 'До\n<pre><code class="language-js">const a = 1 &lt; 2 &amp;&amp; 3 &gt; 2;</code></pre>\nПосле')
  assertWellFormed(html)
})

test('closes an unterminated fence instead of leaking it', () => {
  const html = toTelegramHtml('```\nnever closed')
  assert.equal(html, '<pre><code>never closed</code></pre>')
  assertWellFormed(html)
})

test('renders links, headings, lists and quotes', () => {
  assert.equal(
    toTelegramHtml('См. [документацию](https://example.com/a?x=1&y=2).'),
    'См. <a href="https://example.com/a?x=1&amp;y=2">документацию</a>.',
  )
  assert.equal(toTelegramHtml('## Заголовок'), '<b>Заголовок</b>')
  assert.equal(toTelegramHtml('- один\n- два'), '• один\n• два')
  assert.equal(toTelegramHtml('1. первый\n2. второй'), '1. первый\n2. второй')
  assert.equal(toTelegramHtml('> цитата'), '<blockquote>цитата</blockquote>')
})

test('nests emphasis inside strike and code inside bold', () => {
  assert.equal(toTelegramHtml('~~**оба**~~'), '<s><b>оба</b></s>')
  assert.equal(toTelegramHtml('**Важно: `npm test`**'), '<b>Важно: <code>npm test</code></b>')
})

test('leaves markup inside code spans alone', () => {
  assert.equal(toTelegramHtml('Значение `a*b*c` и `x_y_`'), 'Значение <code>a*b*c</code> и <code>x_y_</code>')
})

test('returns an empty string for empty input', () => {
  assert.equal(toTelegramHtml(''), '')
  assert.equal(toTelegramHtml('   \n\n '), '')
})

test('render() pairs HTML with the original text', () => {
  const { html, plain } = render('**ответ**')
  assert.equal(html, '<b>ответ</b>')
  assert.equal(plain, '**ответ**')
})

test('a realistic answer stays well formed', () => {
  const answer = [
    '## Итог',
    '',
    'Сделал три вещи:',
    '',
    '1. Добавил `lib/markdown.js`',
    '2. Поправил **гонку** с сообщением-прогрессом',
    '3. Обновил [README](https://github.com/vntoshkv/dsh-telegram-bridge#readme)',
    '',
    '```js',
    'if (a < b && c > d) {',
    '  console.log("x")',
    '}',
    '```',
    '',
    '> Замечание: тег <b> в ответе остаётся текстом.',
  ].join('\n')
  const html = toTelegramHtml(answer)
  assertWellFormed(html)
  assert.ok(html.includes('<b>Итог</b>'))
  assert.ok(html.includes('<pre><code class="language-js">'))
})

test('converts a long answer quickly', () => {
  const answer = '**жирный** и `код` и [ссылка](https://example.com)\n'.repeat(800)
  const started = Date.now()
  const html = toTelegramHtml(answer)
  const elapsed = Date.now() - started
  assert.ok(html.length > answer.length, 'conversion produces tags')
  assert.ok(elapsed < 2000, `conversion took ${elapsed}ms`)
  assertWellFormed(html)
})
test('fitChunks keeps every rendered chunk inside one message', () => {
  const nasty = [
    '&&& <<< >>> '.repeat(400),
    '```js',
    'if (a < b && c > d) { x = 1 }',
    '```',
    '**' + 'жирный '.repeat(2000) + '**',
  ].join('\n')
  const chunks = fitChunks(nasty, 3040, 4000)
  assert.ok(chunks.length > 1, 'the document is split')
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0)
    assert.ok(toTelegramHtml(chunk).length <= 4000, 'each chunk fits one message')
  }
  const squeeze = (value) => value.replace(/\s+/g, '')
  assert.equal(squeeze(chunks.join('')), squeeze(nasty), 'no text is lost')
})

test('fitChunks leaves a document that already fits in one chunk', () => {
  const chunks = fitChunks('**Ответ** готов', 3040, 4000)
  assert.deepEqual(chunks, ['**Ответ** готов'])
})

test('fitChunks terminates when escaping alone would overflow', () => {
  const many = '&'.repeat(5000)
  const chunks = fitChunks(many, 3040, 4000)
  assert.ok(chunks.length >= 2)
  for (const chunk of chunks) assert.ok(toTelegramHtml(chunk).length <= 4000)
})
