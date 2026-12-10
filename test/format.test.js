import assert from 'node:assert/strict'
import test from 'node:test'
import { answerOf, hasToolCall, progressLabel, shortId, splitText, truncate } from '../lib/format.js'

test('shortId drops the session prefix so the code is visible', () => {
  assert.equal(shortId('session-1230dc3f-9f7f-4ee9-976a-0470b338fa97'), '1230dc3f')
  assert.equal(shortId('session-6be0ebdc-0956-48e2-aad9-c977cada9fdd'), '6be0ebdc')
})

test('shortId keeps an id without the prefix intact', () => {
  assert.equal(shortId('6be0ebdc-0956-48e2-aad9-c977cada9fdd'), '6be0ebdc')
  assert.equal(shortId(''), '')
  assert.equal(shortId(undefined), '')
})

test('truncate stops at the limit and marks the cut', () => {
  assert.equal(truncate('коротко', 20), 'коротко')
  assert.equal(truncate('abcdefghij', 5), 'abcd…')
})

test('splitText keeps chunks under the limit', () => {
  const chunks = splitText('слово '.repeat(200), 100)
  assert.ok(chunks.length > 1)
  for (const chunk of chunks) assert.ok(chunk.length <= 100)
})
test('answerOf ignores a step that calls tools', () => {
  const planning = {
    content: [
      { type: 'text', text: 'Сейчас посмотрю файл.' },
      { type: 'tool-call', id: 'c1', name: 'read' },
    ],
  }
  const answer = { content: [{ type: 'text', text: 'Готово, файл прочитан.' }] }
  assert.equal(answerOf(planning), '')
  assert.equal(answerOf(answer), 'Готово, файл прочитан.')
  assert.equal(hasToolCall(planning), true)
  assert.equal(hasToolCall(answer), false)
})

test('answerOf drops reasoning blocks but keeps text', () => {
  const message = {
    content: [
      { type: 'reasoning', text: 'внутренние рассуждения' },
      { type: 'text', text: 'Ответ.' },
    ],
  }
  assert.equal(answerOf(message), 'Ответ.')
  assert.equal(answerOf(undefined), '')
})
test('progressLabel counts tools with Russian plural forms', () => {
  assert.equal(progressLabel(1, 'read'), '⚙️ 1 инструмент · read')
  assert.equal(progressLabel(3, 'pwsh'), '⚙️ 3 инструмента · pwsh')
  assert.equal(progressLabel(7, 'grep'), '⚙️ 7 инструментов · grep')
  assert.equal(progressLabel(11, 'grep'), '⚙️ 11 инструментов · grep')
  assert.equal(progressLabel(21, 'read'), '⚙️ 21 инструмент · read')
})

test('progressLabel adds the clock only after five seconds', () => {
  assert.equal(progressLabel(2, 'read', 3), '⚙️ 2 инструмента · read')
  assert.equal(progressLabel(2, 'read', 12), '⚙️ 2 инструмента · read · 12 с')
  assert.equal(progressLabel(0, '', 0), '⚙️ 0 инструментов')
})
