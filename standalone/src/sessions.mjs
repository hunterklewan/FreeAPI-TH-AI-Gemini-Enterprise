/**
 * In-memory LRU session store for Discovery Engine conversation reuse
 * via message prefix fingerprinting (ported from sessions.py).
 */

import { messageFingerprint } from "./prompting.mjs"

export class SessionStore {
  /**
   * @param {{ maxSessions?: number, ttlMs?: number }} [opts]
   */
  constructor({ maxSessions = 128, ttlMs = 60 * 60 * 1000 } = {}) {
    this.maxSessions = maxSessions
    this.ttlMs = ttlMs
    /** @type {Map<string, { conversationId: string | null, model: string | null, requestFingerprints: string[], lastResponseFingerprint: string | null, updatedAt: number }>} */
    this._sessions = new Map()
  }

  /**
   * Evict expired entries and enforce LRU max size.
   */
  _prune() {
    const now = Date.now()
    for (const [key, sess] of this._sessions) {
      if (now - sess.updatedAt > this.ttlMs) {
        this._sessions.delete(key)
      }
    }
    while (this._sessions.size > this.maxSessions) {
      const oldestKey = this._sessions.keys().next().value
      if (oldestKey === undefined) break
      this._sessions.delete(oldestKey)
    }
  }

  /**
   * Compute a stable session key from request headers or initial conversation messages.
   * @param {Array<Record<string, any>>} messages
   * @param {string | null} [explicitSessionId]
   * @returns {string}
   */
  deriveKey(messages, explicitSessionId = null) {
    if (explicitSessionId && String(explicitSessionId).trim()) {
      return `id:${String(explicitSessionId).trim()}`
    }
    const seed = messages.slice(0, 2)
    return `fp:${seed.map(messageFingerprint).join(":")}`
  }

  /**
   * Determine whether an existing Discovery Engine session can be reused.
   * @param {string} sessionKey
   * @param {Array<Record<string, any>>} messages
   * @param {string | null} [model]
   * @returns {{ conversationId: string | null, tailMessages: Array<Record<string, any>>, isBootstrap: boolean }}
   */
  prepare(sessionKey, messages, model = null) {
    this._prune()
    const sess = this._sessions.get(sessionKey)
    if (!sess) {
      return { conversationId: null, tailMessages: messages, isBootstrap: true }
    }

    // Refresh LRU position
    this._sessions.delete(sessionKey)
    sess.updatedAt = Date.now()
    this._sessions.set(sessionKey, sess)

    const current = messages.map(messageFingerprint)
    const previous = sess.requestFingerprints
    const prefixMatches =
      current.length >= previous.length &&
      previous.every((fp, i) => fp === current[i])

    if (
      !sess.conversationId ||
      !prefixMatches ||
      (model && sess.model && sess.model !== model)
    ) {
      return { conversationId: null, tailMessages: messages, isBootstrap: true }
    }

    const tail = messages.slice(previous.length)
    if (
      tail.length > 0 &&
      String(tail[0]?.role || "").toLowerCase() === "assistant" &&
      messageFingerprint(tail[0]) === sess.lastResponseFingerprint
    ) {
      tail.shift()
    }

    if (tail.length === 0) {
      return {
        conversationId: sess.conversationId,
        tailMessages: messages.length > 0 ? [messages[messages.length - 1]] : [],
        isBootstrap: false,
      }
    }

    return {
      conversationId: sess.conversationId,
      tailMessages: tail,
      isBootstrap: false,
    }
  }

  /**
   * Persist session state after a completed turn.
   * @param {string} sessionKey
   * @param {{ conversationId: string, model: string, requestMessages: Array<Record<string, any>>, responseMessage: Record<string, any> }} data
   */
  complete(
    sessionKey,
    { conversationId, model, requestMessages, responseMessage }
  ) {
    this._sessions.delete(sessionKey)
    this._sessions.set(sessionKey, {
      conversationId,
      model,
      requestFingerprints: requestMessages.map(messageFingerprint),
      lastResponseFingerprint: messageFingerprint(responseMessage),
      updatedAt: Date.now(),
    })
    this._prune()
  }

  clear() {
    this._sessions.clear()
  }

  invalidate(sessionKey) {
    this._sessions.delete(sessionKey)
  }
}
