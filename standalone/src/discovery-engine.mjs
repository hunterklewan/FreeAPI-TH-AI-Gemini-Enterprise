/**
 * Direct Google Discovery Engine (Vertex AI Search) client for Gemini Enterprise.
 * Uses only Web Standard APIs (fetch, crypto.subtle, TextDecoder).
 */

import {
  buildCookieHeader,
  DEFAULT_CSESIDX,
  DEFAULT_TENANT_ID,
} from "./auth.mjs"

function waitForShared(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  })
}

function requestDeadline(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function retryAfterMs(response) {
  const value = response.headers.get("retry-after")
  if (!value) return undefined
  const seconds = Number(value)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined
}

export const DISCOVERY_ENGINE_BASE =
  "https://content-us-discoveryengine.googleapis.com/v1alpha/locations/us"
export const AUTH_PORTAL_BASE = "https://vertexaisearch.cloud.google"
export const API_CLIENT_HEADER = "gemini-enterprise-classic/1.0.0"
export const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"

const DEFAULT_DATA_STORES = [
  "collections/default_collection/dataStores/canva_mcp_data",
  "collections/default_collection/dataStores/citizen-announcement_1793980447630",
  "collections/default_collection/dataStores/google-sheets_mcp_data",
]

export class ProtocolError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, retryAfterMs?: number }} [opts]
   */
  constructor(message, { status, retryAfterMs } = {}) {
    super(message)
    this.name = "ProtocolError"
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

/**
 * Base64url encode bytes without padding.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function b64uEncode(bytes) {
  return Buffer.from(bytes).toString("base64url")
}

/**
 * Base64url decode string into bytes.
 * @param {string} input
 * @returns {Uint8Array}
 */
export function b64uDecode(input) {
  return new Uint8Array(Buffer.from(String(input || ""), "base64url"))
}

/**
 * Sign an HS256 JWT using Web Crypto HMAC-SHA256.
 * @param {string} xsrfToken - base64url encoded HMAC secret
 * @param {string} keyId
 * @param {string} csesidx
 * @param {number} [nowSec]
 * @returns {Promise<string>}
 */
export async function signHs256Jwt(
  xsrfToken,
  keyId,
  csesidx,
  nowSec = Math.floor(Date.now() / 1000)
) {
  const enc = new TextEncoder()
  const keyBytes = b64uDecode(xsrfToken)
  const header = { alg: "HS256", typ: "JWT", kid: keyId }
  const payload = {
    iss: AUTH_PORTAL_BASE,
    aud: "https://content-us-discoveryengine.googleapis.com",
    sub: `csesidx/${csesidx}`,
    iat: nowSec,
    exp: nowSec + 300,
    nbf: nowSec,
  }
  const hEnc = b64uEncode(enc.encode(JSON.stringify(header)))
  const pEnc = b64uEncode(enc.encode(JSON.stringify(payload)))
  const signingInput = `${hEnc}.${pEnc}`
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    enc.encode(signingInput)
  )
  return `${signingInput}.${b64uEncode(new Uint8Array(sigBuf))}`
}

/**
 * Incrementally extract complete top-level JSON objects from a chunked string stream
 * (handles Google's streaming JSON array format: `[{...},\n{...}]`).
 * @param {ReadableStream<Uint8Array>} body
 * @returns {AsyncGenerator<Record<string, any>, void, unknown>}
 */
export async function* parseJsonStream(body) {
  const reader = body.getReader()
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let parts = [], depth = 0, inString = false, escaped = false
  let doneReading = false, array = false, closed = false, seen = false, comma = false, size = 0
  function* scan(chunk) {
    let start = depth ? 0 : -1
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]
      if (!depth) {
        if (/\s/.test(ch)) continue
        if (ch === "[" && !seen && !array && !closed) { array = true; continue }
        if (ch === "]" && array && !closed && !comma) { closed = true; continue }
        if (ch === "," && seen && !comma && !closed) { comma = true; continue }
        if (ch !== "{" || closed || (array && seen && !comma)) throw new ProtocolError("Invalid JSON stream framing")
        start = i
        depth = 1
        comma = false
        continue
      }
      if (inString) {
        if (escaped) escaped = false
        else if (ch === "\\") escaped = true
        else if (ch === '"') inString = false
      } else if (ch === '"') inString = true
      else if (ch === "{") depth++
      else if (ch === "}" && --depth === 0) {
        parts.push(chunk.slice(start, i + 1))
        let object
        try { object = JSON.parse(parts.join("")) }
        catch { throw new ProtocolError("Malformed JSON object in stream") }
        parts = []; size = 0; start = -1; seen = true
        yield object
      }
    }
    if (depth && start >= 0) {
      const part = chunk.slice(start)
      size += part.length
      if (size > 16 * 1024 * 1024) throw new ProtocolError("JSON stream object exceeds size limit")
      parts.push(part)
    }
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) { doneReading = true; break }
      if (value) yield* scan(decoder.decode(value, { stream: true }))
    }
    yield* scan(decoder.decode())
    if (depth || (array && !closed) || comma) throw new ProtocolError("Truncated JSON stream")
  } finally {
    if (!doneReading) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function isAuthErrorMessage(msg) {
  return (
    msg.includes("INVALID_CSESIDX") ||
    msg.includes("MISSING_COOKIES") ||
    msg.includes("HTTP 401")
  )
}

export class DiscoveryEngineClient {
  /**
   * @param {Object} opts
   * @param {import('./auth.mjs').AuthState} opts.auth
   * @param {() => Promise<import('./auth.mjs').AuthState | null>} [opts.refreshAuth]
   * @param {typeof fetch} [opts.fetchImpl]
   * @param {string[]} [opts.dataStores]
   * @param {number} [opts.timeoutMs]
   */
  constructor({
    auth,
    refreshAuth,
    fetchImpl = fetch,
    dataStores = DEFAULT_DATA_STORES,
    timeoutMs = 60_000,
  }) {
    this.auth = auth
    this.tenantId = auth?.tenant_id || DEFAULT_TENANT_ID
    this.csesidx = auth?.csesidx || DEFAULT_CSESIDX
    this.refreshAuth = refreshAuth
    this.fetchImpl = fetchImpl
    this.dataStores = dataStores
    this.timeoutMs = timeoutMs
    /** @type {{ token: string, expMs: number } | null} */
    this._cachedJwt = null
    /** @type {{ models: any[], expMs: number } | null} */
    this._cachedModels = null
    this._generation = 0
    this._modelsFlight = null
    this._jwtFlight = null
    this._prewarmFlight = null
    this._warmSessions = []
  }

  /** @param {import('./auth.mjs').AuthState} next */
  updateAuth(next) {
    const oldCookies = this.auth?.cookies || {}
    const newCookies = next?.cookies || {}
    const oldKeys = Object.keys(oldCookies)
    const unchanged = (this.auth?.tenant_id || DEFAULT_TENANT_ID) === (next?.tenant_id || DEFAULT_TENANT_ID) &&
      (this.auth?.csesidx || DEFAULT_CSESIDX) === (next?.csesidx || DEFAULT_CSESIDX) &&
      oldKeys.length === Object.keys(newCookies).length &&
      oldKeys.every((key) => Object.hasOwn(newCookies, key) && oldCookies[key] === newCookies[key])
    this.auth = next
    if (next.csesidx) this.csesidx = next.csesidx
    if (next.tenant_id) this.tenantId = next.tenant_id
    if (unchanged) return
    this._generation++
    this._modelsFlight = null
    this._jwtFlight = null
    this._cachedJwt = null
    this._prewarmFlight = null
    this._cachedModels = null
    this._warmSessions = []
  }

  async _tryRefresh(expectedGeneration = this._generation) {
    if (!this.refreshAuth || expectedGeneration !== this._generation) return false
    try {
      const refreshed = await this.refreshAuth()
      if (expectedGeneration !== this._generation) return false
      if (refreshed) {
        this.updateAuth(refreshed)
        return true
      }
    } catch {
      // ignore refresh failures and surface original error
    }
    return false
  }

  /**
   * Fetch and parse the dynamic list of enabled models from the portal home page,
   * caching the parsed list for 1 hour (3,600,000 ms).
   * Falls back to the static list if unauthenticated or if fetching fails.
   * @param {AbortSignal} [signal]
   * @returns {Promise<import('./models.mjs').ModelSpec[]>}
   */
  cachedModels() {
    return this._cachedModels?.models
  }

  refreshModelsInBackground() {
    if (this.auth?.cookies && Object.keys(this.auth.cookies).length &&
        (!this._cachedModels || Date.now() >= this._cachedModels.expMs) &&
        Date.now() >= (this._modelsRetryAt || 0)) {
      void this.fetchAvailableModels().catch(() => {})
    }
  }

  async fetchAvailableModels(signal) {
    if (signal?.aborted) throw signal.reason
    if (!this._modelsFlight) {
      const generation = this._generation
      const flight = this._loadModels(generation).finally(() => {
        if (this._modelsFlight === flight) this._modelsFlight = null
      })
      this._modelsFlight = flight
    }
    return waitForShared(this._modelsFlight, signal)
  }

  async _loadModels(generation) {
    const nowMs = Date.now()
    if (this._cachedModels && nowMs < this._cachedModels.expMs) {
      return this._cachedModels.models
    }

    const { GEMINI_ENTERPRISE_MODELS, parseModelsFromPortalHtml, mergeModels } = await import("./models.mjs")
    const hasSession = Boolean(this.auth?.cookies && Object.keys(this.auth.cookies).length > 0)
    if (!hasSession) {
      return GEMINI_ENTERPRISE_MODELS
    }

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const cookie = buildCookieHeader(this.auth?.cookies || {})
        const homeUrl = `${AUTH_PORTAL_BASE}/us/home/cid/${encodeURIComponent(this.tenantId)}?csesidx=${encodeURIComponent(this.csesidx)}`
        const resp = await this.fetchImpl(homeUrl, {
          headers: {
            Cookie: cookie,
            "User-Agent": USER_AGENT,
            Referer: `${AUTH_PORTAL_BASE}/`,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        })

        if (resp.status === 401) {
          if (attempt === 1 && generation === this._generation && (await this._tryRefresh(generation))) {
            generation = this._generation
            continue
          }
        }

        if (!resp.ok) {
          throw new ProtocolError(`Failed to fetch portal HTML: HTTP ${resp.status}`, { status: resp.status })
        }

        const html = await resp.text()
        const dynamic = parseModelsFromPortalHtml(html)
        const merged = mergeModels(dynamic, GEMINI_ENTERPRISE_MODELS)
        if (generation !== this._generation) return merged
        this._cachedModels = {
          models: merged,
          expMs: nowMs + 3600000,
        }
        return merged
      } catch (err) {
        if (attempt === 1 && err.status !== 403 && isAuthErrorMessage(err.message) && generation === this._generation && (await this._tryRefresh(generation))) {
          generation = this._generation
          continue
        }
        // On failure, fall back to static list
        if (generation === this._generation) this._modelsRetryAt = Date.now() + 30000
        return GEMINI_ENTERPRISE_MODELS
      }
    }
    return GEMINI_ENTERPRISE_MODELS
  }

  /**
   * Fetch XSRF secret from Vertex AI Search portal and sign a 5-min HS256 JWT (cached 270s).
   * @param {AbortSignal} [signal]
   * @returns {Promise<string>}
   */
  async getJwt(signal) {
    if (signal?.aborted) throw signal.reason
    if (this._cachedJwt && Date.now() < this._cachedJwt.expMs - 30_000) return this._cachedJwt.token
    if (!this._jwtFlight) {
      const generation = this._generation
      const flight = this._loadJwt(generation).finally(() => {
        if (this._jwtFlight === flight) this._jwtFlight = null
      })
      this._jwtFlight = flight
    }
    return waitForShared(this._jwtFlight, signal)
  }

  async _loadJwt(generation) {
    const nowMs = Date.now()
    if (this._cachedJwt && nowMs < this._cachedJwt.expMs - 30_000) {
      return this._cachedJwt.token
    }

    for (let attempt = 1; attempt <= 2; attempt++) {
      const cookie = buildCookieHeader(this.auth?.cookies || {})
      const xsrfUrl = `${AUTH_PORTAL_BASE}/auth/getoxsrf?csesidx=${encodeURIComponent(this.csesidx)}`
      const resp = await this.fetchImpl(xsrfUrl, {
        headers: {
          Cookie: cookie,
          "User-Agent": USER_AGENT,
          Referer: `${AUTH_PORTAL_BASE}/`,
          Accept: "*/*",
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      })

      if (!resp.ok) {
        const detail = await resp.text().catch(() => "")
        const err = new ProtocolError(
          `Google Discovery Engine auth returned HTTP ${resp.status}: ${detail.slice(0, 400)}`,
          { status: resp.status, retryAfterMs: retryAfterMs(resp) }
        )
        if (attempt === 1 && resp.status !== 403 && isAuthErrorMessage(err.message) && generation === this._generation && (await this._tryRefresh(generation))) {
          generation = this._generation
          continue
        }
        throw err
      }

      const raw = await resp.text()
      const clean = raw.replace(/^\)\]\}'/, "").trim()
      let data
      try {
        data = JSON.parse(clean)
      } catch {
        throw new ProtocolError("Invalid JSON response from /auth/getoxsrf")
      }

      const xsrfToken = data?.xsrfToken
      const keyId = data?.keyId
      if (!xsrfToken || !keyId) {
        const msg = JSON.stringify(data).slice(0, 300)
        const err = new ProtocolError(
          `Failed to obtain XSRF token or keyId: ${msg}`
        )
        if (attempt === 1 && isAuthErrorMessage(msg) && generation === this._generation && (await this._tryRefresh(generation))) {
          generation = this._generation
          continue
        }
        throw err
      }

      const jwt = await signHs256Jwt(xsrfToken, keyId, this.csesidx, Math.floor(nowMs / 1000))
      if (generation === this._generation) this._cachedJwt = { token: jwt, expMs: nowMs + 270_000 }
      return jwt
    }

    throw new ProtocolError("Failed to obtain Discovery Engine JWT")
  }

  /**
   * Create a new Discovery Engine conversation session.
   * @param {AbortSignal} [signal]
   * @returns {Promise<string>}
   */
  async createConversation(signal) {
    let generation = this._generation
    for (let attempt = 1; attempt <= 2; attempt++) {
      const jwt = await this.getJwt(signal)
      if (generation !== this._generation) throw new ProtocolError("Auth changed mid-request", { status: 401 })
      const body = {
        configId: this.tenantId,
        additionalParams: { token: "-", origin: "ORIGIN_UNSPECIFIED" },
        createSessionRequest: { session: { name: "-", displayName: "" } },
      }
      const resp = await this.fetchImpl(
        `${DISCOVERY_ENGINE_BASE}/widgetCreateSession`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${jwt}`,
            "X-Goog-Api-Client": API_CLIENT_HEADER,
            Origin: AUTH_PORTAL_BASE,
            Referer: `${AUTH_PORTAL_BASE}/`,
            "User-Agent": USER_AGENT,
          },
          body: JSON.stringify(body),
          signal: requestDeadline(signal, this.timeoutMs),
        }
      )

      if (!resp.ok) {
        const detail = await resp.text().catch(() => "")
        const err = new ProtocolError(
          `widgetCreateSession returned HTTP ${resp.status}: ${detail.slice(0, 400)}`,
          { status: resp.status, retryAfterMs: retryAfterMs(resp) }
        )
        if (attempt === 1 && resp.status === 401 && generation === this._generation) {
          this._cachedJwt = null
          if (await this._tryRefresh(generation)) {
            generation = this._generation
            continue
          }
        }
        throw err
      }

      const data = await resp.json()
      if (generation !== this._generation) throw new ProtocolError("Auth changed mid-request", { status: 401 })
      const sessionName = data?.session?.name
      if (!sessionName) {
        throw new ProtocolError("widgetCreateSession did not return a session name")
      }
      return String(sessionName)
    }

    throw new ProtocolError("Failed to create Discovery Engine session")
  }

  /**
   * Stream response text chunks from `widgetStreamAssist`.
   * Yields `{ text, sessionName }`.
   * @param {string} conversationId
   * @param {string} prompt
   * @param {{ signal?: AbortSignal, timeZone?: string, languageCode?: string, serverTools?: boolean, modelId?: string }} [opts]
   * @returns {AsyncGenerator<{ text: string, sessionName: string }, void, unknown>}
   */
  _takeWarmSession() {
    const now = Date.now()
    while (this._warmSessions.length > 0) {
      const entry = this._warmSessions.shift()
      if (entry && now < entry.expMs) return entry.name
    }
    return ""
  }

  async prewarm(signal) {
    const hasSession = Boolean(this.auth?.cookies && Object.keys(this.auth.cookies).length > 0)
    if (!hasSession) return
    if (this._prewarmFlight) return waitForShared(this._prewarmFlight, signal)
    const generation = this._generation
    const flight = (async () => {
      await this.getJwt(signal)
      const now = Date.now()
      this._warmSessions = this._warmSessions.filter((x) => now < x.expMs)
      if (this._warmSessions.length === 0 && generation === this._generation) {
        let name
        try {
          name = await this.createConversation(signal)
        } catch (error) {
          if (generation !== this._generation) return
          throw error
        }
        if (generation === this._generation && name) {
          this._warmSessions.push({ name, expMs: Date.now() + 10 * 60_000 })
        }
      }
    })().finally(() => { if (this._prewarmFlight === flight) this._prewarmFlight = null })
    this._prewarmFlight = flight
    return waitForShared(flight, signal)
  }

  prewarmInBackground() {
    const hasSession = Boolean(this.auth?.cookies && Object.keys(this.auth.cookies).length > 0)
    if (!hasSession) return
    if (this._cachedJwt && Date.now() < this._cachedJwt.expMs - 30_000 && this._warmSessions.length > 0) return
    void this.prewarm().catch(() => {})
  }

  async *sendStream(conversationId, prompt, opts = {}) {
    let generation = this._generation
    let sessionName = conversationId
    let usedWarm = false
    let resp = null

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (!sessionName || !sessionName.startsWith("collections/")) {
        const warm = attempt === 1 ? this._takeWarmSession() : ""
        if (warm) {
          sessionName = warm
          usedWarm = true
        } else {
          sessionName = await this.createConversation(opts.signal)
          usedWarm = false
        }
      }
      if (generation !== this._generation) throw new ProtocolError("Auth changed mid-request", { status: 401 })
      const jwt = await this.getJwt(opts.signal)
      if (generation !== this._generation) throw new ProtocolError("Auth changed mid-request", { status: 401 })
      const body = {
        configId: this.tenantId,
        additionalParams: { token: "-", origin: "ORIGIN_UNSPECIFIED" },
        streamAssistRequest: {
          session: sessionName,
          query: { parts: [{ text: prompt }] },
          filter: "",
          fileIds: [],
          answerGenerationMode: "NORMAL",
          // Select the enabled Google model instead of always falling back to the tenant default.
          ...(opts.modelId ? { generationSpec: { modelId: String(opts.modelId) } } : {}),
          agentsSpec: {},
          ...(opts.serverTools === false
            ? {}
            : {
                toolsSpec: {
                  vertexAiSearchSpec: {
                    dataStoreSpecs: this.dataStores.map((ds) => ({ dataStore: ds })),
                  },
                  toolRegistry: "default_tool_registry",
                },
              }),
          languageCode: opts.languageCode || "en-US",
          userMetadata: { timeZone: opts.timeZone || "Asia/Bangkok" },
          assistSkippingMode: "REQUEST_ASSIST",
        },
      }

      const headerAbort = new AbortController()
      const headerTimer = setTimeout(() => {
        headerAbort.abort(new DOMException(`Timed out waiting for stream headers after ${this.timeoutMs}ms`, "TimeoutError"))
      }, this.timeoutMs)
      let res
      try {
        const signal = opts.signal ? AbortSignal.any([opts.signal, headerAbort.signal]) : headerAbort.signal
        res = await this.fetchImpl(
          `${DISCOVERY_ENGINE_BASE}/widgetStreamAssist`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${jwt}`,
              "X-Goog-Api-Client": API_CLIENT_HEADER,
              Origin: AUTH_PORTAL_BASE,
              Referer: `${AUTH_PORTAL_BASE}/`,
              "User-Agent": USER_AGENT,
            },
            body: JSON.stringify(body),
            signal,
          }
        )
      } finally {
        clearTimeout(headerTimer)
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => "")
        const err = new ProtocolError(
          `widgetStreamAssist returned HTTP ${res.status}: ${detail.slice(0, 400)}`,
          { status: res.status, retryAfterMs: retryAfterMs(res) }
        )
        if (attempt === 1 && usedWarm && (res.status === 400 || res.status === 404)) {
          sessionName = ""
          continue
        }
        if (attempt === 1 && res.status === 401 && generation === this._generation) {
          this._cachedJwt = null
          if (await this._tryRefresh(generation)) {
            generation = this._generation
            sessionName = ""
            continue
          }
        }
        throw err
      }

      resp = res
      break
    }

    if (!resp || !resp.body) {
      throw new ProtocolError("Empty streaming response body from Discovery Engine")
    }

    if (generation !== this._generation) {
      await resp.body.cancel().catch(() => {})
      throw new ProtocolError("Auth changed mid-request", { status: 401 })
    }
    for await (const obj of parseJsonStream(resp.body)) {
      const replies = obj?.streamAssistResponse?.answer?.replies
      if (!Array.isArray(replies)) continue
      for (const reply of replies) {
        const text = reply?.groundedContent?.content?.text
        if (text) {
          yield { text: String(text), sessionName }
        }
      }
    }
  }
}
