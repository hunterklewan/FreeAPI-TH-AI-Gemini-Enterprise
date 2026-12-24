/**
 * Gemini Enterprise credential parsing, CDP browser session sync,
 * and optional macOS Keychain fallback reader.
 */

export const DEFAULT_TENANT_ID =
  process.env.AIPASS_DISCOVERY_ENGINE_CID ||
  "70e36ff1-c0e0-4da7-841e-017ad9c3c4eb"

export const DEFAULT_CSESIDX =
  process.env.AIPASS_DISCOVERY_ENGINE_CSESIDX || "735410566"

export const KEYCHAIN_SERVICE = "hermes-aipass-auth"

export const DISCOVERY_ENGINE_COOKIES = new Set([
  "__Host-C_OSES",
  "__Secure-C_SES",
  "OSES",
  "CSES",
  "SAPISID",
  "SSID",
  "HSID",
  "APISID",
  "SID",
])

/**
 * @typedef {Object} AuthState
 * @property {Record<string, string>} cookies
 * @property {string} [csesidx]
 * @property {string} [tenant_id]
 * @property {string | null} [expires_at]
 */

/**
 * Build an HTTP Cookie header string from a cookie dictionary.
 * @param {Record<string, string>} cookies
 * @returns {string}
 */
export function buildCookieHeader(cookies) {
  return Object.entries(cookies || {})
    .filter(([k, v]) => k && v !== undefined && v !== null && String(v) !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join("; ")
}

/**
 * Parse a raw `Cookie:` header string into a key-value map.
 * @param {string} header
 * @returns {Record<string, string>}
 */
export function parseCookieHeader(header) {
  /** @type {Record<string, string>} */
  const out = {}
  const cleaned = String(header || "")
    .replace(/^\s*cookie\s*:\s*/i, "")
    .trim()
  if (!cleaned) return out
  for (const part of cleaned.split(";")) {
    const idx = part.indexOf("=")
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) out[key] = val
  }
  return out
}

/**
 * Extract `csesidx` and `cid`/`tenant_id` query parameters from a URL string.
 * @param {string} urlStr
 * @returns {{ csesidx?: string, tenant_id?: string }}
 */
export function extractParamsFromUrl(urlStr) {
  /** @type {{ csesidx?: string, tenant_id?: string }} */
  const found = {}
  const urlMatch = String(urlStr || "").match(/https?:\/\/[^\s'"]+/i)
  const target = urlMatch ? urlMatch[0] : String(urlStr || "")
  try {
    const url = new URL(target)
    const csesidx = url.searchParams.get("csesidx")
    if (csesidx) found.csesidx = csesidx
    const pathCid = url.pathname.match(/\/cid\/([^/?#]+)/i)
    const cid =
      url.searchParams.get("cid") ||
      url.searchParams.get("configId") ||
      (pathCid ? pathCid[1] : null)
    if (cid) found.tenant_id = cid
  } catch {
    const csMatch = target.match(/[?&]csesidx=(\d+)/)
    if (csMatch) found.csesidx = csMatch[1]
    const cidMatch = target.match(
      /(?:[?&](?:cid|configId)=|\/cid\/)([0-9a-f-]{16,}|[^/?&#\s]+)/i
    )
    if (cidMatch) found.tenant_id = cidMatch[1]
  }
  return found
}

/**
 * Parse user-supplied credential input:
 * 1. JSON string (`{ cookies, csesidx, tenant_id }` or raw cookie object)
 * 2. cURL command containing `-H 'Cookie: ...'` or `-b '...'`
 * 3. Raw `Cookie:` header string
 * @param {string | Record<string, any> | null | undefined} input
 * @returns {AuthState}
 */
export function parseCredentialInput(input) {
  if (!input) {
    return {
      cookies: {},
      csesidx: DEFAULT_CSESIDX,
      tenant_id: DEFAULT_TENANT_ID,
      expires_at: null,
    }
  }

  if (typeof input === "object") {
    return normalizeAuthObject(input)
  }

  const trimmed = String(input).trim()
  if (!trimmed) {
    return {
      cookies: {},
      csesidx: DEFAULT_CSESIDX,
      tenant_id: DEFAULT_TENANT_ID,
      expires_at: null,
    }
  }

  // 1. Try JSON object
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object") {
        return normalizeAuthObject(parsed)
      }
    } catch {
      // fall through to cURL / Cookie header parsing
    }
  }

  // 2. Extract URL params (`csesidx`, `cid`/`tenant_id`) from anywhere in pasted text
  const urlParams = extractParamsFromUrl(trimmed)

  // 3. Try cURL command extraction
  if (/\bcurl\b/i.test(trimmed)) {
    let cookieStr = ""
    const hMatch = trimmed.match(/-H\s+['"]cookie:\s*([^'"]+)['"]/i)
    const bMatch = trimmed.match(/(?:-b|--cookie)\s+['"]([^'"]+)['"]/i)
    if (hMatch) cookieStr = hMatch[1]
    else if (bMatch) cookieStr = bMatch[1]
    return {
      cookies: parseCookieHeader(cookieStr),
      csesidx: urlParams.csesidx || DEFAULT_CSESIDX,
      tenant_id: urlParams.tenant_id || DEFAULT_TENANT_ID,
      expires_at: null,
    }
  }

  // 4. Multi-line paste (e.g. URL on one line + Cookie: header on another line)
  const cookieLineMatch = trimmed.match(/^\s*cookie\s*:\s*(.+)$/im)
  const rawCookieSource = cookieLineMatch
    ? cookieLineMatch[1]
    : trimmed
        .split(/\r?\n/)
        .filter((line) => !/^\s*https?:\/\//i.test(line))
        .join("; ")

  return {
    cookies: parseCookieHeader(rawCookieSource),
    csesidx: urlParams.csesidx || DEFAULT_CSESIDX,
    tenant_id: urlParams.tenant_id || DEFAULT_TENANT_ID,
    expires_at: null,
  }
}

/**
 * @param {Record<string, any>} raw
 * @returns {AuthState}
 */
function normalizeAuthObject(raw) {
  if (raw.cookies && typeof raw.cookies === "object") {
    /** @type {Record<string, string>} */
    const cookies = {}
    for (const [k, v] of Object.entries(raw.cookies)) {
      if (v !== undefined && v !== null) cookies[String(k)] = String(v)
    }
    return {
      cookies,
      csesidx: raw.csesidx ? String(raw.csesidx) : DEFAULT_CSESIDX,
      tenant_id: raw.tenant_id ? String(raw.tenant_id) : DEFAULT_TENANT_ID,
      expires_at: raw.expires_at ? String(raw.expires_at) : null,
    }
  }
  if (typeof raw.cookie_header === "string") {
    return {
      cookies: parseCookieHeader(raw.cookie_header),
      csesidx: raw.csesidx ? String(raw.csesidx) : DEFAULT_CSESIDX,
      tenant_id: raw.tenant_id ? String(raw.tenant_id) : DEFAULT_TENANT_ID,
      expires_at: raw.expires_at ? String(raw.expires_at) : null,
    }
  }
  // Treat flat string map as cookie dictionary
  /** @type {Record<string, string>} */
  const flatCookies = {}
  for (const [k, v] of Object.entries(raw)) {
    if (
      k === "csesidx" ||
      k === "tenant_id" ||
      k === "expires_at" ||
      typeof v !== "string"
    ) {
      continue
    }
    flatCookies[k] = v
  }
  return {
    cookies: flatCookies,
    csesidx: raw.csesidx ? String(raw.csesidx) : DEFAULT_CSESIDX,
    tenant_id: raw.tenant_id ? String(raw.tenant_id) : DEFAULT_TENANT_ID,
    expires_at: raw.expires_at ? String(raw.expires_at) : null,
  }
}

/**
 * Serialize AuthState into compact JSON suitable for Magpie auth storage.
 * @param {AuthState} state
 * @returns {string}
 */
export function serializeAuthState(state) {
  return JSON.stringify({
    cookies: state.cookies || {},
    csesidx: state.csesidx || DEFAULT_CSESIDX,
    tenant_id: state.tenant_id || DEFAULT_TENANT_ID,
    expires_at: state.expires_at || null,
  })
}

/**
 * Validate whether an AuthState has enough Google Discovery Engine cookies.
 * @param {AuthState | null | undefined} state
 * @returns {{ ok: boolean, missing: string[], matched: string[] }}
 */
export function validateAuthState(state) {
  const cookies = state?.cookies || {}
  const keys = Object.keys(cookies).filter((k) => Boolean(cookies[k]))
  const matched = keys.filter((k) => DISCOVERY_ENGINE_COOKIES.has(k))
  const hasSessionCookie =
    Boolean(cookies["__Secure-C_SES"]) ||
    Boolean(cookies["__Host-C_OSES"]) ||
    Boolean(cookies["CSES"]) ||
    Boolean(cookies["OSES"]) ||
    Boolean(cookies["SID"])
  const missing = []
  if (!hasSessionCookie) {
    missing.push("__Secure-C_SES / __Host-C_OSES / SID")
  }
  return { ok: hasSessionCookie && keys.length > 0, missing, matched }
}

/**
 * Optional read-only migration helper: load existing credentials from macOS Keychain.
 * @returns {Promise<AuthState | null>}
 */
export async function loadFromKeychain() {
  if (process.platform !== "darwin") return null
  const account = process.env.USER || "hermes"
  try {
    const proc = Bun.spawn(
      [
        "security",
        "find-generic-password",
        "-a",
        account,
        "-s",
        KEYCHAIN_SERVICE,
        "-w",
      ],
      { stdout: "pipe", stderr: "ignore" }
    )
    const text = await new Response(proc.stdout).text()
    const code = await proc.exited
    if (code !== 0 || !text.trim()) return null
    const state = parseCredentialInput(text.trim())
    return validateAuthState(state).ok ? state : null
  } catch {
    return null
  }
}

/**
 * Send a single CDP command over WebSocket and wait for its matching response.
 * @param {string} wsUrl
 * @param {string} method
 * @param {Record<string, any>} [params]
 * @param {number} [timeoutMs]
 * @returns {Promise<any>}
 */
function cdpCall(wsUrl, method, params = {}, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const id = 1
    let settled = false
    const ws = new WebSocket(wsUrl)
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        try {
          ws.close()
        } catch {}
        reject(new Error(`CDP timeout waiting for ${method}`))
      }
    }, timeoutMs)

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ id, method, params }))
    })
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data))
        if (msg.id !== id) return
        settled = true
        clearTimeout(timer)
        ws.close()
        if (msg.error) reject(new Error(msg.error.message || "CDP error"))
        else resolve(msg.result)
      } catch (err) {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          ws.close()
          reject(err)
        }
      }
    })
    ws.addEventListener("error", (err) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(new Error(`CDP WebSocket error: ${err?.message || "connection failed"}`))
      }
    })
  })
}

/**
 * Sync Google Discovery Engine cookies + `csesidx` / `tenant_id` from a running browser CDP endpoint.
 * Falls back to checking existing Keychain only when `fallbackKeychain` is true.
 * @param {{ port?: number, host?: string, timeoutMs?: number, fallbackKeychain?: boolean }} [opts]
 * @returns {Promise<AuthState | null>}
 */
export async function syncFromCDP({
  port = Number(process.env.AIPASS_CDP_PORT || 9222),
  host = "127.0.0.1",
  timeoutMs = 5000,
  fallbackKeychain = false,
} = {}) {
  try {
    const resp = await fetch(`http://${host}:${port}/json/list`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!resp.ok) throw new Error(`CDP HTTP ${resp.status}`)
    const targets = await resp.json()
    if (!Array.isArray(targets) || targets.length === 0) {
      throw new Error("No open browser tabs found on CDP")
    }

    const portalTarget =
      targets.find(
        (t) =>
          typeof t?.url === "string" &&
          (t.url.includes("vertexaisearch.cloud.google") ||
            t.url.includes("discoveryengine") ||
            t.url.includes("aipass"))
      ) || targets.find((t) => typeof t?.webSocketDebuggerUrl === "string")

    if (!portalTarget?.webSocketDebuggerUrl) {
      throw new Error("No debuggable browser tab found on CDP")
    }

    const params = extractParamsFromUrl(String(portalTarget.url || ""))
    const result = await cdpCall(
      portalTarget.webSocketDebuggerUrl,
      "Network.getAllCookies",
      {},
      timeoutMs
    )
    const rawCookies = Array.isArray(result?.cookies) ? result.cookies : []
    /** @type {Record<string, string>} */
    const cookies = {}
    let earliestExpiry = null
    for (const c of rawCookies) {
      const domain = String(c?.domain || "")
      if (
        !domain.includes("google") &&
        !domain.includes("vertexaisearch") &&
        !domain.includes("aipass")
      ) {
        continue
      }
      const name = String(c?.name || "")
      const value = String(c?.value || "")
      if (!name || !value) continue
      if (
        DISCOVERY_ENGINE_COOKIES.has(name) ||
        domain.includes("vertexaisearch.cloud.google")
      ) {
        cookies[name] = value
        if (
          typeof c?.expires === "number" &&
          c.expires > 0 &&
          (earliestExpiry === null || c.expires < earliestExpiry)
        ) {
          earliestExpiry = c.expires
        }
      }
    }

    const state = {
      cookies,
      csesidx: params.csesidx || DEFAULT_CSESIDX,
      tenant_id: params.tenant_id || DEFAULT_TENANT_ID,
      expires_at:
        earliestExpiry !== null
          ? new Date(earliestExpiry * 1000).toISOString()
          : null,
    }
    if (validateAuthState(state).ok) return state
  } catch {
    // Fall through to optional Keychain fallback
  }

  if (fallbackKeychain) {
    return loadFromKeychain()
  }
  return null
}

export const AUTH_PORTAL_BASE = "https://vertexaisearch.cloud.google"
export const AIPASS_GE_OPEN_URL = "https://de.aipass.net/ge/open"

/**
 * Verify that an AuthState can actually obtain a Discovery Engine XSRF token.
 * Rejects stale/expired cookies instead of reporting false login success.
 * @param {AuthState | null | undefined} state
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: boolean, error?: string, status?: number }>}
 */
export async function verifyDiscoveryEngineAuth(
  state,
  { fetchImpl = fetch, timeoutMs = 10_000 } = {}
) {
  const local = validateAuthState(state)
  if (!local.ok) {
    return {
      ok: false,
      error: `Missing required Google session cookies (${local.missing.join(", ")}).`,
    }
  }
  const csesidx = state?.csesidx || DEFAULT_CSESIDX
  const url = `${AUTH_PORTAL_BASE}/auth/getoxsrf?csesidx=${encodeURIComponent(csesidx)}`
  try {
    const resp = await fetchImpl(url, {
      headers: {
        Cookie: buildCookieHeader(state?.cookies || {}),
        Referer: `${AUTH_PORTAL_BASE}/`,
        Accept: "*/*",
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const raw = await resp.text()
    const clean = raw.replace(/^\)\]\}'/, "").trim()
    if (!resp.ok) {
      let detail = clean.slice(0, 200)
      try {
        const parsed = JSON.parse(clean)
        if (parsed?.status || parsed?.message) {
          detail = `${parsed.message || "Auth rejected"} (${parsed.status || resp.status})`
        }
      } catch {}
      return {
        ok: false,
        status: resp.status,
        error: `Google Discovery Engine session invalid: ${detail}`,
      }
    }
    const parsed = JSON.parse(clean)
    if (!parsed?.xsrfToken || !parsed?.keyId) {
      return {
        ok: false,
        error: "Google Discovery Engine did not return an XSRF token.",
      }
    }
    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      error: `Failed to verify Google Discovery Engine session: ${String(err?.message || err)}`,
    }
  }
}

/**
 * Resolve Magpie `getAuth()` object into a normalized AuthState.
 * @param {any} auth
 * @returns {AuthState}
 */
export function authStateFromMagpie(auth) {
  if (!auth) return parseCredentialInput(null)
  if (typeof auth === "string") return parseCredentialInput(auth)
  if (auth.type === "api" && auth.key) return parseCredentialInput(auth.key)
  if (auth.access) return parseCredentialInput(auth.access)
  if (auth.key) return parseCredentialInput(auth.key)
  return parseCredentialInput(auth)
}
