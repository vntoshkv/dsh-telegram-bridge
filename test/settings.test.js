import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeChatIds, sameOrigin } from '../lib/settings.js'

/**
 * Build a fake request.
 * @param {Record<string, string>} headers Request headers.
 * @returns {any} Minimal request.
 */
function request(headers) {
  return { headers }
}

test('accepts a request with no Origin as a local client', () => {
  assert.equal(sameOrigin(request({ host: '127.0.0.1:58409' }), '127.0.0.1'), true)
})

test('accepts the real settings page on a loopback bind', () => {
  assert.equal(
    sameOrigin(request({ host: '127.0.0.1:58409', origin: 'http://127.0.0.1:58409' }), '127.0.0.1'),
    true,
  )
  assert.equal(
    sameOrigin(request({ host: 'localhost:58409', origin: 'http://localhost:58409' }), '127.0.0.1'),
    true,
  )
  assert.equal(
    sameOrigin(request({ host: '[::1]:58409', origin: 'http://[::1]:58409' }), '::1'),
    true,
  )
})

test('refuses a DNS-rebound page that matches its own Host header', () => {
  // The listener is loopback-only, so no legitimate page has another hostname.
  assert.equal(
    sameOrigin(request({ host: 'evil.example:58409', origin: 'http://evil.example:58409' }), '127.0.0.1'),
    false,
  )
})

test('refuses an origin that does not match the Host header', () => {
  assert.equal(
    sameOrigin(request({ host: '127.0.0.1:58409', origin: 'http://evil.example:58409' }), '127.0.0.1'),
    false,
  )
})

test('refuses a malformed Origin', () => {
  assert.equal(sameOrigin(request({ host: '127.0.0.1:58409', origin: 'not a url' }), '127.0.0.1'), false)
})

test('treats an unknown bind address as loopback', () => {
  assert.equal(
    sameOrigin(request({ host: '127.0.0.1:58409', origin: 'http://127.0.0.1:58409' }), ''),
    true,
  )
  assert.equal(
    sameOrigin(request({ host: 'evil.example:58409', origin: 'http://evil.example:58409' }), ''),
    false,
  )
})

test('keeps the pair check when the server is bound off loopback', () => {
  assert.equal(
    sameOrigin(request({ host: '192.168.1.5:58409', origin: 'http://192.168.1.5:58409' }), '192.168.1.5'),
    true,
  )
  assert.equal(
    sameOrigin(request({ host: '192.168.1.5:58409', origin: 'http://evil.example:58409' }), '192.168.1.5'),
    false,
  )
})

test('normalizes chat ids', () => {
  assert.deepEqual(normalizeChatIds('1, -100200, x, 1'), ['1', '-100200'])
  assert.deepEqual(normalizeChatIds(['5', ' 6 ']), ['5', '6'])
  assert.deepEqual(normalizeChatIds(''), [])
})
