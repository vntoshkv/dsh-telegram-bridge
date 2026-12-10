import assert from 'node:assert/strict'
import test from 'node:test'
import { shortId, splitText, truncate } from '../lib/format.js'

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
