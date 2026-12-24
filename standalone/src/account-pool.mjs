/**
 * Multi-account Google Discovery Engine credential pool for the local
 * Gemini Enterprise OpenAI-compatible server.
 *
 * - Stores up to MAX_ACCOUNTS cookie sets in a local mode-600 JSON file.
 * - Keeps the legacy single-account auth file in sync with the active account.
 * - Rotates accounts before any stream chunk is emitted when Google returns
 *   HTTP 429 (daily/user quota) or HTTP 401 (expired session).
 * - Prefixes stored remote session names with the owning account ID so a
 *   conversation resumes on the account that created it.
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  DEFAULT_CSESIDX,
  DEFAULT_TENANT_ID,
  validateAuthState,
} from "./auth.mjs";

const MAX_ACCOUNTS_DEFAULT = 12;

function shortHash(text) {
  return createHash("sha256").update(String(text || "")).digest("hex").slice(0, 12);
}

function clip(text, n = 220) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/**
 * Stable-ish account identity from Google cookies. Prefers long-lived account
 * cookies over short-lived session tokens so re-syncing the same account
 * updates the existing pool entry instead of creating duplicates.
 * @param {Record<string, string>} cookies
 */
export function accountFingerprint(cookies) {
  const c = cookies || {};
  const identity = [
    c.SAPISID || "",
    c["__Secure-1PAPISID"] || "",
    c["__Secure-3PAPISID"] || "",
    c.SSID || "",
  ].join("|");
  if (identity.replace(/\|/g, "")) return shortHash(identity);
  const fallback = [
    c["__Secure-C_SES"] || "",
    c["__Host-C_OSES"] || "",
    c.SID || "",
  ].join("|");
  return shortHash(fallback);
}

/**
 * Next midnight in America/Los_Angeles (Google Cloud daily quota reset).
 * Falls back to +12h if timezone data is unavailable.
 * @param {number} [nowMs]
 */
export function nextQuotaResetMs(nowMs = Date.now()) {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const partsOf = (date) => {
      const out = {};
      for (const p of fmt.formatToParts(date)) {
        if (p.type !== "literal") out[p.type] = p.value;
      }
      return out;
    };
    const now = new Date(nowMs);
    const cur = partsOf(now);
    const y = Number(cur.year);
    const m = Number(cur.month);
    const d = Number(cur.day);
    const nextDay = new Date(Date.UTC(y, m - 1, d + 1));
    const ny = nextDay.getUTCFullYear();
    const nm = nextDay.getUTCMonth() + 1;
    const nd = nextDay.getUTCDate();
    for (const offset of [-7, -8]) {
      const guessUtc = Date.UTC(ny, nm - 1, nd, 0, 0, 0) - offset * 3600_000;
      const p = partsOf(new Date(guessUtc));
      if (
        Number(p.year) === ny &&
        Number(p.month) === nm &&
        Number(p.day) === nd &&
        p.hour === "00" &&
        p.minute === "00"
      ) {
        return guessUtc;
      }
    }
  } catch {}
  return nowMs + 12 * 3600_000;
}

function encodeConversation(accountId, rawConversationId) {
  if (!rawConversationId) return "";
  const raw = String(rawConversationId);
  if (!raw.startsWith("collections/")) return raw;
  return `acct:${accountId}|${raw}`;
}

function decodeConversation(conversationId) {
  const s = String(conversationId || "");
  const m = s.match(/^acct:([^|]+)\|(.*)$/);
  if (!m) return { accountId: null, rawConversationId: s };
  return { accountId: m[1], rawConversationId: m[2] };
}

function isQuotaError(err) {
  const status = Number(err?.status);
  const text = String(err?.message || err || "");
  return (
    status === 429 ||
    /resource_exhausted|usage limit|quota|rate limit/i.test(text)
  );
}

function isAuthError(err) {
  return Number(err?.status) === 401;
}

function poolError(message, status, extra = {}) {
  const err = new Error(message);
  err.name = "AccountPoolError";
  err.status = status;
  Object.assign(err, extra);
  return err;
}

function normalizeAccountState(state) {
  return {
    cookies: state?.cookies && typeof state.cookies === "object" ? { ...state.cookies } : {},
    csesidx: state?.csesidx ? String(state.csesidx) : DEFAULT_CSESIDX,
    tenant_id: state?.tenant_id ? String(state.tenant_id) : DEFAULT_TENANT_ID,
    expires_at: state?.expires_at ? String(state.expires_at) : null,
  };
}

export class AccountPool {
  /**
   * @param {Object} opts
   * @param {string} opts.file - accounts JSON path (mode 600)
   * @param {import('./auth.mjs').AuthState | null} [opts.legacyAuth]
   * @param {(state: import('./auth.mjs').AuthState) => void} [opts.persistLegacy]
   * @param {(auth: import('./auth.mjs').AuthState) => import('./discovery-engine.mjs').DiscoveryEngineClient} opts.makeClient
   * @param {typeof fetch} [opts.fetchImpl]
   * @param {number} [opts.maxAccounts]
   * @param {number} [opts.now] - test hook
   */
  constructor({
    file,
    legacyAuth = null,
    persistLegacy = null,
    makeClient,
    fetchImpl = fetch,
    maxAccounts = MAX_ACCOUNTS_DEFAULT,
    now = Date.now,
  }) {
    this.file = file;
    this.legacyAuth = legacyAuth;
    this.persistLegacy = persistLegacy;
    this.makeClient = makeClient;
    this.fetchImpl = fetchImpl;
    this.maxAccounts = maxAccounts;
    this.now = now;
    this.activeId = null;
    this.accounts = [];
    this.clients = new Map();
    this._generation = 0;
    this._lastModelsCache = null;
    this._load();
    if (!this.accounts.length && legacyAuth) {
      const local = validateAuthState(legacyAuth);
      if (local.ok) this._insertAccount(normalizeAccountState(legacyAuth), { label: "" });
    }
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const data = JSON.parse(raw);
      const list = Array.isArray(data?.accounts) ? data.accounts : [];
      for (const item of list) {
        const state = normalizeAccountState(item);
        if (!validateAuthState(state).ok) continue;
        const id = item.id || accountFingerprint(state.cookies);
        if (this.accounts.some((a) => a.id === id)) continue;
        this.accounts.push({
          id,
          label: String(item.label || ""),
          ...state,
          added_at: item.added_at || new Date(this.now()).toISOString(),
          last_used_at: item.last_used_at || null,
          exhausted_until: Number(item.exhausted_until) || 0,
          invalid_until: Number(item.invalid_until) || 0,
          last_error: item.last_error ? String(item.last_error).slice(0, 240) : null,
        });
      }
      if (this.accounts.length) {
        const aid = String(data?.active_id || "");
        this.activeId = this.accounts.some((a) => a.id === aid)
          ? aid
          : this.accounts[0].id;
      }
    } catch {
      // Missing or malformed file: start empty and migrate legacy auth if any.
    }
  }

  _save() {
    const tmp = `${this.file}.tmp`;
    const payload = {
      version: 1,
      active_id: this.activeId,
      accounts: this.accounts.map((a) => ({
        id: a.id,
        label: a.label,
        cookies: a.cookies,
        csesidx: a.csesidx,
        tenant_id: a.tenant_id,
        expires_at: a.expires_at,
        added_at: a.added_at,
        last_used_at: a.last_used_at,
        exhausted_until: a.exhausted_until,
        invalid_until: a.invalid_until,
        last_error: a.last_error,
      })),
    };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
      try {
        fs.chmodSync(tmp, 0o600);
      } catch {}
      fs.renameSync(tmp, this.file);
      try {
        fs.chmodSync(this.file, 0o600);
      } catch {}
    } catch (err) {
      console.warn(`[gemini-enterprise-api] cannot persist account pool: ${err?.message || err}`);
    }
  }

  _stateOf(account) {
    return {
      cookies: { ...account.cookies },
      csesidx: account.csesidx,
      tenant_id: account.tenant_id,
      expires_at: account.expires_at || null,
    };
  }

  _uniqueLabel(base, excludeId = null) {
    const clean = String(base || "").trim().slice(0, 60);
    if (!clean) return "";
    const taken = new Set(
      this.accounts
        .filter((a) => !excludeId || a.id !== excludeId)
        .map((a) => String(a.label || "").trim().toLowerCase())
    );
    if (!taken.has(clean.toLowerCase())) return clean;
    for (let n = 2; n < 1000; n++) {
      const suffix = ` (${n})`;
      const candidate = `${clean.slice(0, 60 - suffix.length).trimEnd()}${suffix}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${clean.slice(0, 54)} (${this.accounts.length + 1})`;
  }

  _insertAccount(state, { label = "", setActive = true, existing = null } = {}) {
    const id = existing?.id || accountFingerprint(state.cookies);
    const existingInList = this.accounts.find((a) => a.id === id);
    let account;
    if (existingInList) {
      account = existingInList;
      account.cookies = state.cookies;
      account.csesidx = state.csesidx;
      account.tenant_id = state.tenant_id;
      account.expires_at = state.expires_at;
      if (label) {
        account.label = this._uniqueLabel(label, account.id) || account.label;
      }
      account.exhausted_until = 0;
      account.invalid_until = 0;
      account.last_error = null;
    } else {
      if (this.accounts.length >= this.maxAccounts) {
        throw poolError(`account pool is full (${this.maxAccounts} accounts)`, 409);
      }
      const fallbackLabel = `account-${this.accounts.length + 1}`;
      account = {
        id,
        label: this._uniqueLabel(label || fallbackLabel) || fallbackLabel,
        ...state,
        added_at: new Date(this.now()).toISOString(),
        last_used_at: null,
        exhausted_until: 0,
        invalid_until: 0,
        last_error: null,
      };
      this.accounts.push(account);
    }
    this.clients.delete(id);
    if (setActive) this.activeId = id;
    this._generation++;
    this._lastModelsCache = null;
    this._save();
    if (this.persistLegacy) this.persistLegacy(this._stateOf(account));
    return { account, created: !existingInList };
  }

  /**
   * Add or update an imported Google credential snapshot.
   * @param {import('./auth.mjs').AuthState} state
   * @param {{ label?: string, setActive?: boolean }} [opts]
   */
  addAccount(state, { label = "", setActive = true } = {}) {
    if (!validateAuthState(state).ok) {
      throw poolError("incomplete Google credentials", 400);
    }
    const clean = normalizeAccountState(state);
    const result = this._insertAccount(clean, { label, setActive });
    return {
      id: result.account.id,
      label: result.account.label,
      created: result.created,
      accounts_count: this.accounts.length,
    };
  }

  /** Legacy compatibility used by server ensureAuth(). */
  updateAuth(next) {
    if (next && validateAuthState(next).ok) {
      this._insertAccount(normalizeAccountState(next), { setActive: true });
    }
  }

  _isUsable(account, nowMs = this.now()) {
    if (!account) return false;
    if (account.exhausted_until && account.exhausted_until > nowMs) return false;
    if (account.invalid_until && account.invalid_until > nowMs) return false;
    return true;
  }

  _candidates(preferredId = null) {
    const nowMs = this.now();
    const usable = this.accounts.filter((a) => this._isUsable(a, nowMs));
    if (!usable.length) return [];
    const out = [];
    const push = (a) => {
      if (a && this._isUsable(a, nowMs) && !out.includes(a)) out.push(a);
    };
    if (this.activeId) push(usable.find((a) => a.id === this.activeId));
    if (preferredId) push(usable.find((a) => a.id === preferredId));
    const rest = usable
      .filter((a) => !out.includes(a))
      .sort((a, b) => Number(a.last_used_at || 0) - Number(b.last_used_at || 0));
    for (const a of rest) out.push(a);
    return out;
  }

  _clientFor(account) {
    let client = this.clients.get(account.id);
    if (!client) {
      client = this.makeClient(this._stateOf(account), { fetchImpl: this.fetchImpl });
      this.clients.set(account.id, client);
    }
    return client;
  }

  get _generationValue() {
    return this._generation;
  }

  _activeAccount() {
    return (
      this.accounts.find((a) => a.id === this.activeId) ||
      this._candidates()[0] ||
      this.accounts[0] ||
      null
    );
  }

  get auth() {
    const a = this._activeAccount();
    if (!a) {
      return {
        cookies: {},
        csesidx: DEFAULT_CSESIDX,
        tenant_id: DEFAULT_TENANT_ID,
        expires_at: null,
      };
    }
    return this._stateOf(a);
  }

  cachedModels() {
    if (this._lastModelsCache) return this._lastModelsCache;
    const active = this._activeAccount();
    if (active) {
      const c = this.clients.get(active.id);
      if (c?.cachedModels?.()) return c.cachedModels();
    }
    for (const c of this.clients.values()) {
      if (c?.cachedModels?.()) return c.cachedModels();
    }
    return null;
  }

  async fetchAvailableModels(signal) {
    // Prefer an account with fresh cache; otherwise try usable accounts in order.
    const ordered = this._candidates();
    for (const a of ordered) {
      const c = this._clientFor(a);
      if (c?.cachedModels?.()) return c.cachedModels();
    }
    let lastErr;
    for (const a of ordered) {
      const c = this._clientFor(a);
      try {
        return await c.fetchAvailableModels(signal);
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) throw lastErr;
    return undefined;
  }

  refreshModelsInBackground() {
    const active = this._activeAccount();
    if (!active) return;
    try {
      this._clientFor(active).refreshModelsInBackground?.();
    } catch {}
  }

  _markQuotaExhausted(account, err) {
    const nowMs = this.now();
    let until = 0;
    const retry = Number(err?.retryAfterMs);
    const message = String(err?.message || "");
    const dailyLimit = /daily usage limit|USER_RATE_LIMIT_EXCEEDED|daily limit/i.test(message);
    if (!dailyLimit && Number.isFinite(retry) && retry > 0) {
      until = nowMs + Math.min(retry, 24 * 3600_000);
    } else {
      until = nextQuotaResetMs(nowMs);
      if (until <= nowMs) until = nowMs + 3600_000;
    }
    account.exhausted_until = until;
    account.last_error = `429: ${clip(message || "quota exceeded")}`;
    this._save();
  }

  _markAuthInvalid(account, err) {
    const nowMs = this.now();
    account.invalid_until = nowMs + 10 * 60_000;
    account.last_error = `401: ${clip(err?.message || "auth expired")}`;
    this._save();
  }

  _markUsed(account) {
    const nowMs = this.now();
    account.last_used_at = nowMs;
    account.exhausted_until = 0;
    account.invalid_until = 0;
    account.last_error = null;
    this.activeId = account.id;
    this._save();
    if (this.persistLegacy) this.persistLegacy(this._stateOf(account));
  }

  /**
   * @param {string} conversationId
   * @param {string} prompt
   * @param {{ signal?: AbortSignal, modelId?: string, [key: string]: any }} [opts]
   */
  async *sendStream(conversationId, prompt, opts = {}) {
    const parsed = decodeConversation(conversationId);
    const candidates = this._candidates(parsed.accountId);
    const { bootstrapPrompt: fullPrompt, ...clientOpts } = opts || {};
    if (!candidates.length) {
      if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      throw poolError(
        "All Gemini Enterprise accounts are temporarily exhausted or need cookie re-sync. " +
          "Sync another account with the browser extension or wait for the quota reset.",
        429,
        { retryAfterMs: 120_000 }
      );
    }

    let lastErr = null;
    for (const account of candidates) {
      if (opts?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const client = this._clientFor(account);
      const rawConversationId = parsed.accountId === account.id ? parsed.rawConversationId : "";
      // A conversation that switches away from its owning account starts a new
      // remote session, so it must receive full history rather than a delta.
      const outboundPrompt =
        parsed.accountId && parsed.accountId !== account.id && fullPrompt
          ? fullPrompt
          : prompt;
      let yielded = false;
      try {
        for await (const chunk of client.sendStream(rawConversationId, outboundPrompt, clientOpts)) {
          if (!yielded) {
            yielded = true;
            this._markUsed(account);
          }
          const rawSession = chunk?.sessionName || rawConversationId || "";
          yield {
            ...chunk,
            sessionName: encodeConversation(account.id, rawSession),
          };
        }
        return;
      } catch (err) {
        if (yielded || opts?.signal?.aborted) throw err;
        if (isQuotaError(err)) {
          this._markQuotaExhausted(account, err);
          lastErr = err;
          continue;
        }
        if (isAuthError(err)) {
          this._markAuthInvalid(account, err);
          lastErr = err;
          continue;
        }
        throw err;
      }
    }
    if (lastErr && isQuotaError(lastErr)) {
      lastErr.retryAfterMs = Math.max(Number(lastErr.retryAfterMs) || 0, 120_000);
    }
    throw lastErr || poolError("All Gemini Enterprise accounts are unavailable", 429, { retryAfterMs: 120_000 });
  }

  /**
   * Public, non-secret status for /auth/status and /health.
   */
  publicStatus() {
    const nowMs = this.now();
    const activeId = this.activeId;
    return {
      accounts_count: this.accounts.length,
      active_account_id: activeId || null,
      accounts: this.accounts.map((a) => ({
        id: a.id,
        label: a.label,
        active: a.id === activeId,
        added_at: a.added_at,
        last_used_at: a.last_used_at ? new Date(a.last_used_at).toISOString() : null,
        expires_at: a.expires_at || null,
        exhausted: !!(a.exhausted_until && a.exhausted_until > nowMs),
        exhausted_until: a.exhausted_until && a.exhausted_until > nowMs
          ? new Date(a.exhausted_until).toISOString()
          : null,
        available: this._isUsable(a, nowMs),
        last_error: a.last_error || null,
      })),
    };
  }
}
