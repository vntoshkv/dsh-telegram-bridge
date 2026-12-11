/**
 * Chat-to-session binding storage.
 *
 * The Telegram chat a message arrives from must survive a Harness restart, so
 * the bot keeps one small JSON document next to the rest of the DSH user data.
 * Writes are coalesced and atomic (temporary file plus rename) so a crash never
 * leaves a half-written state file behind.
 *
 * @module telegram-bridge/lib/state
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

const VERSION = 1

/** Persistent chat bindings and the long-poll offset. */
export class StateStore {
  /**
   * @param {string} file Absolute path of the JSON document.
   */
  constructor(file) {
    this.file = file
    this.data = { version: VERSION, offset: 0, chats: {} }
    this.dirty = false
    this.timer = null
    this.writer = null
  }

  /** Read the document, tolerating a missing or unreadable file. */
  async load() {
    let parsed
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'))
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    if (Number.isSafeInteger(parsed.offset) && parsed.offset > 0) this.data.offset = parsed.offset
    if (parsed.chats && typeof parsed.chats === 'object') {
      const chats = {}
      for (const [chatId, binding] of Object.entries(parsed.chats)) {
        if (binding && typeof binding === 'object' && typeof binding.sessionId === 'string' && binding.sessionId !== '') {
          chats[chatId] = { sessionId: binding.sessionId, at: Number(binding.at) || Date.now() }
        }
      }
      this.data.chats = chats
    }
  }

  /** First update id to request from Telegram. */
  get offset() {
    return this.data.offset
  }

  set offset(value) {
    if (!Number.isSafeInteger(value) || value < 0 || this.data.offset === value) return
    this.data.offset = value
    this.save()
  }

  /**
   * Read one chat's binding.
   * @param {number|string} chatId Telegram chat id.
   * @returns {{ sessionId: string, at: number } | undefined}
   */
  chat(chatId) {
    return this.data.chats[String(chatId)]
  }

  /** Every binding, in insertion order. */
  chats() {
    return Object.entries(this.data.chats).map(([chatId, binding]) => ({ chatId, ...binding }))
  }

  /**
   * Find the chat a session is mirrored into.
   * @param {string} sessionId Session identity.
   * @returns {string | undefined} Chat id.
   */
  chatForSession(sessionId) {
    for (const [chatId, binding] of Object.entries(this.data.chats)) {
      if (binding.sessionId === sessionId) return chatId
    }
    return undefined
  }

  /**
   * Bind one chat to one session, keeping the relation one-to-one.
   * @param {number|string} chatId Telegram chat id.
   * @param {string} sessionId Session identity.
   */
  bind(chatId, sessionId) {
    const id = String(chatId)
    for (const [other, binding] of Object.entries(this.data.chats)) {
      if (other !== id && binding.sessionId === sessionId) delete this.data.chats[other]
    }
    this.data.chats[id] = { sessionId, at: Date.now() }
    this.save()
  }

  /**
   * Remove one chat's binding.
   * @param {number|string} chatId Telegram chat id.
   * @returns {boolean} Whether a binding existed.
   */
  unbind(chatId) {
    const id = String(chatId)
    if (!this.data.chats[id]) return false
    delete this.data.chats[id]
    this.save()
    return true
  }

  /** Schedule a coalesced write. */
  save() {
    this.dirty = true
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.write()
    }, 250)
    this.timer.unref?.()
  }

  /**
   * Write pending changes now.
   *
   * A write already in flight serializes an older snapshot, so waiting for it is
   * not enough: the loop keeps going until no pending change remains, which is
   * what callers of `flush` assume.
   * @returns {Promise<void>} Resolves once the document on disk is current.
   */
  async flush() {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await this.write()
      if (this.writer) await this.writer
      if (!this.dirty) return
    }
  }

  /** Serialize one atomic write of the current document. */
  async write() {
    if (!this.dirty) return
    if (this.writer) return this.writer
    this.dirty = false
    const body = JSON.stringify(this.data, null, 2)
    this.writer = (async () => {
      try {
        await mkdir(path.dirname(this.file), { recursive: true })
        const temporary = `${this.file}.tmp`
        await writeFile(temporary, body, 'utf8')
        await rename(temporary, this.file)
      } catch {
        this.dirty = true
      } finally {
        this.writer = null
      }
    })()
    return this.writer
  }
}
