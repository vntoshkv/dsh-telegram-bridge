import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { StateStore } from '../lib/state.js'

test('flush persists a change made while a write is in flight', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tb-state-'))
  const file = path.join(dir, 'state.json')
  try {
    const store = new StateStore(file)
    await store.load()
    // Make the first write slow, then mutate while it runs.
    const write = store.write.bind(store)
    let delayed = false
    store.write = async () => {
      if (!delayed) {
        delayed = true
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
      return write()
    }
    store.offset = 10
    const flushing = store.flush()
    await new Promise((resolve) => setTimeout(resolve, 10))
    store.offset = 20
    await flushing
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.offset, 20, 'the later change must reach the file')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('flush writes bindings before it resolves', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tb-state-'))
  const file = path.join(dir, 'state.json')
  try {
    const store = new StateStore(file)
    await store.load()
    store.bind('42', 'session-abc')
    await store.flush()
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.chats['42'].sessionId, 'session-abc')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
