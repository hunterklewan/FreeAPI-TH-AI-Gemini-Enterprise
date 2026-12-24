#!/usr/bin/env node
// Local OpenAI-compatible HTTP server for Google Gemini Enterprise (TH-AI Passport).
// Reuses the MIT-licensed src/ modules from newbiexM/FreeAPI-TH-AI-Gemini-Enterprise.

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";

import {
  DEFAULT_CSESIDX,
  DEFAULT_TENANT_ID,
  DISCOVERY_ENGINE_COOKIES,
  parseCredentialInput,
  serializeAuthState,
  syncFromCDP,
  validateAuthState,
  verifyDiscoveryEngineAuth,
} from "./src/auth.mjs";
import { DiscoveryEngineClient } from "./src/discovery-engine.mjs";
import { AccountPool } from "./src/account-pool.mjs";
import { buildOpenAIModelsPayload, GEMINI_ENTERPRISE_MODELS } from "./src/models.mjs";
import { handleChatCompletions } from "./src/openai.mjs";
import { SessionStore } from "./src/sessions.mjs";

const HOST = process.env.GE_HOST || "127.0.0.1";
const PORT = Number(process.env.GE_PORT || 8095);
const AUTH_FILE =
  process.env.GE_AUTH_FILE ||
  path.join(os.homedir(), ".gemini_enterprise_auth.json");
const ACCOUNTS_FILE =
  process.env.GE_ACCOUNTS_FILE ||
  path.join(path.dirname(AUTH_FILE), ".gemini_enterprise_accounts.json");
const API_KEY_FILE =
  process.env.GE_API_KEY_FILE ||
  path.join(os.homedir(), ".gemini_enterprise_api_key");
const CDP_SYNC = process.env.GE_CDP_SYNC === "1";
const CDP_PORT = Number(process.env.AIPASS_CDP_PORT || 9222);

function loadApiKey() {
  if (process.env.GE_API_KEY) return String(process.env.GE_API_KEY).trim();
  try {
    const existing = fs.readFileSync(API_KEY_FILE, "utf8").trim();
    if (existing) return existing;
  } catch {}
  try {
    fs.mkdirSync(path.dirname(API_KEY_FILE), { recursive: true });
    const key = randomBytes(32).toString("hex");
    fs.writeFileSync(API_KEY_FILE, key + "\n", { mode: 0o600 });
    try {
      fs.chmodSync(API_KEY_FILE, 0o600);
    } catch {}
    console.warn(`[gemini-enterprise-api] generated API key file at ${API_KEY_FILE}`);
    return key;
  } catch (err) {
    console.error(
      `[gemini-enterprise-api] cannot create API key file ${API_KEY_FILE}: ${err?.message || err}`
    );
    process.exit(1);
  }
}

const API_KEY = loadApiKey();

function emptyAuthState() {
  return {
    cookies: {},
    csesidx: DEFAULT_CSESIDX,
    tenant_id: DEFAULT_TENANT_ID,
    expires_at: null,
  };
}

function readAuthFile() {
  try {
    const raw = fs.readFileSync(AUTH_FILE, "utf8");
    if (!raw.trim()) return null;
    let parsed = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {}
    const state = parseCredentialInput(parsed);
    return validateAuthState(state).ok ? state : null;
  } catch {
    return null;
  }
}

function saveAuthFile(state) {
  try {
    fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
    const tmp = `${AUTH_FILE}.tmp`;
    fs.writeFileSync(tmp, serializeAuthState(state) + "\n", { mode: 0o600 });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {}
    fs.renameSync(tmp, AUTH_FILE);
    try {
      fs.chmodSync(AUTH_FILE, 0o600);
    } catch {}
  } catch (err) {
    console.warn(
      `[gemini-enterprise-api] cannot persist refreshed auth: ${err?.message || err}`
    );
  }
}

const initialAuth = readAuthFile() || emptyAuthState();

async function refreshAuth() {
  const fromFile = readAuthFile();
  if (fromFile) return fromFile;
  if (CDP_SYNC) {
    try {
      const state = await syncFromCDP({
        port: CDP_PORT,
        host: "127.0.0.1",
        timeoutMs: 5000,
        fallbackKeychain: false,
      });
      if (state) {
        saveAuthFile(state);
        return state;
      }
    } catch {}
  }
  return null;
}

let lastLegacyMtimeMs = 0;
try {
  lastLegacyMtimeMs = fs.statSync(AUTH_FILE).mtimeMs;
} catch {}

function persistLegacyAuth(state) {
  saveAuthFile(state);
  try {
    lastLegacyMtimeMs = fs.statSync(AUTH_FILE).mtimeMs;
  } catch {}
}

const client = new AccountPool({
  file: ACCOUNTS_FILE,
  legacyAuth: initialAuth,
  persistLegacy: persistLegacyAuth,
  makeClient: (auth, { fetchImpl } = {}) =>
    new DiscoveryEngineClient({
      auth,
      fetchImpl: fetchImpl || fetch,
      refreshAuth: async () => null,
    }),
  maxAccounts: Number(process.env.GE_MAX_ACCOUNTS || 12) || 12,
});

// Keep legacy single-account file imports (login.mjs/edit) discoverable while running.
function syncLegacyAuthFile() {
  try {
    const st = fs.statSync(AUTH_FILE);
    if (st.mtimeMs <= lastLegacyMtimeMs) return;
    lastLegacyMtimeMs = st.mtimeMs;
    const fromFile = readAuthFile();
    if (fromFile && validateAuthState(fromFile).ok) {
      client.addAccount(fromFile, { setActive: true });
    }
  } catch {}
}

const SESSION_OPTS = { maxSessions: 128, ttlMs: 60 * 60 * 1000 };
let sessions = new SessionStore(SESSION_OPTS);
let sessionsGeneration = client._generation;

function getSessions() {
  if (sessionsGeneration !== client._generation) {
    sessions = new SessionStore(SESSION_OPTS);
    sessionsGeneration = client._generation;
  }
  return sessions;
}

async function ensureAuth() {
  syncLegacyAuthFile();
  let check = validateAuthState(client.auth);
  if (check.ok) return check;
  const refreshed = await refreshAuth();
  if (refreshed) {
    client.updateAuth(refreshed);
    check = validateAuthState(client.auth);
  }
  return check;
}

function apiError(message, type = "invalid_request_error", status = 400) {
  return { error: { message, type, status } };
}

function sendJson(res, status, payload) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {}
    return;
  }
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function checkApiKey(req) {
  let supplied = "";
  const auth = req.headers.authorization;
  if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) {
    supplied = auth.replace(/^Bearer\s+/i, "").trim();
  } else if (typeof req.headers["x-api-key"] === "string") {
    supplied = req.headers["x-api-key"].trim();
  } else if (typeof req.headers["api-key"] === "string") {
    supplied = req.headers["api-key"].trim();
  }
  if (!supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(API_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseImportPayload(body) {
  if (!body || typeof body !== "object") {
    return parseCredentialInput(body || null);
  }
  // Browser extension payload: cookies is an array from chrome.cookies.getAll.
  if (Array.isArray(body.cookies)) {
    /** @type {Record<string, string>} */
    const cookies = {};
    let earliestExpiry = null;
    for (const c of body.cookies) {
      const name = String(c?.name || "");
      const value = String(c?.value ?? "");
      const domain = String(c?.domain || "");
      if (!name || !value) continue;
      if (
        !DISCOVERY_ENGINE_COOKIES.has(name) &&
        !domain.includes("vertexaisearch.cloud.google")
      ) {
        continue;
      }
      cookies[name] = value;
      const exp = Number(c?.expirationDate ?? c?.expires);
      if (
        Number.isFinite(exp) &&
        exp > 0 &&
        (earliestExpiry === null || exp < earliestExpiry)
      ) {
        earliestExpiry = exp;
      }
    }
    return {
      cookies,
      csesidx: String(body.csesidx || DEFAULT_CSESIDX),
      tenant_id: String(body.tenant_id || DEFAULT_TENANT_ID),
      expires_at:
        earliestExpiry !== null
          ? new Date(earliestExpiry * 1000).toISOString()
          : null,
    };
  }
  let state;
  if (typeof body.cookieHeader === "string" && body.cookieHeader.trim()) {
    state = parseCredentialInput(body.cookieHeader);
  } else if (typeof body.cookie_header === "string" && body.cookie_header.trim()) {
    state = parseCredentialInput(body.cookie_header);
  } else if (typeof body.curl === "string" && body.curl.trim()) {
    state = parseCredentialInput(body.curl);
  } else if (body.cookies && typeof body.cookies === "object") {
    state = parseCredentialInput({
      cookies: body.cookies,
      csesidx: body.csesidx,
      tenant_id: body.tenant_id,
      expires_at: body.expires_at,
    });
  } else if (typeof body.input === "string") {
    state = parseCredentialInput(body.input);
  } else {
    state = parseCredentialInput(body);
  }
  if (body.csesidx) state.csesidx = String(body.csesidx);
  if (body.tenant_id) state.tenant_id = String(body.tenant_id);
  if (body.expires_at) state.expires_at = String(body.expires_at);
  return state;
}

function cleanErrorText(error) {
  return String(error || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/<[^>]*$/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

async function readJsonBody(req, maxBytes = 131072) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("request body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { cookieHeader: text };
  }
}

async function toWebRequest(req, res) {
  const base = `http://${req.headers.host || `${HOST}:${PORT}`}`;
  const url = new URL(req.url || "/", base);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, String(item));
    } else {
      headers.set(key, String(value));
    }
  }
  let body;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length) body = Buffer.concat(chunks);
  }
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) {
      try {
        abort.abort(new DOMException("Client disconnected", "AbortError"));
      } catch {}
    }
  });
  return new Request(url, {
    method: req.method,
    headers,
    body,
    signal: abort.signal,
  });
}

async function pipeWebResponse(res, webRes) {
  const headers = {};
  for (const [key, value] of webRes.headers) {
    const lower = key.toLowerCase();
    if (
      lower === "connection" ||
      lower === "keep-alive" ||
      lower === "transfer-encoding" ||
      lower === "content-length" ||
      lower === "set-cookie"
    ) {
      continue;
    }
    headers[key] = value;
  }
  res.writeHead(webRes.status, headers);
  if (!webRes.body) {
    res.end();
    return;
  }
  const reader = webRes.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (res.destroyed || res.writableEnded) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise((resolve) => res.once("drain", resolve));
      }
    }
  } catch (err) {
    if (!res.destroyed && !res.writableEnded) {
      try {
        res.end();
      } catch {}
    }
    throw err;
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  if (!res.writableEnded) res.end();
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || "GET";
    const url = new URL(
      req.url || "/",
      `http://${req.headers.host || `${HOST}:${PORT}`}`
    );
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers":
          "Authorization, Content-Type, X-API-Key, Api-Key",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }

    if (pathname === "/health" && method === "GET") {
      const accountStatus = client.publicStatus ? client.publicStatus() : null;
      sendJson(res, 200, {
        ok: true,
        service: "gemini-enterprise-api",
        version: "1.0.5",
        authConfigured: validateAuthState(client.auth).ok,
        models: client.cachedModels()?.length || GEMINI_ENTERPRISE_MODELS.length,
        accounts: accountStatus?.accounts_count ?? 0,
        availableAccounts: accountStatus?.accounts?.filter((a) => a.available).length ?? 0,
      });
      return;
    }

    // Automatic cookie sync endpoint for the browser extension. Accepts either
    // chrome.cookies.getAll() array (preferred), a Cookie header, or JSON.
    if (pathname === "/auth/import" && method === "POST") {
      if (!checkApiKey(req)) {
        sendJson(
          res,
          401,
          apiError(
            `Invalid or missing API key. Use "Authorization: Bearer <key>" with the key from ${API_KEY_FILE}`,
            "authentication_error",
            401
          )
        );
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, apiError(String(err?.message || err), "invalid_request_error", 400));
        return;
      }
      const state = parseImportPayload(body);
      const local = validateAuthState(state);
      if (!local.ok) {
        sendJson(res, 400, {
          ok: false,
          error: `Missing required Google cookies (${local.missing.join(", ") || "none found"}). Log in to Gemini Enterprise / TH-AI Passport in this browser, then sync again.`,
          missing: local.missing,
          matched: local.matched,
        });
        return;
      }
      const shouldVerify = body.verify !== false;
      let verified = false;
      if (shouldVerify) {
        const v = await verifyDiscoveryEngineAuth(state, { timeoutMs: 15000 });
        if (!v.ok) {
          sendJson(res, 400, {
            ok: false,
            error: `Google rejected these cookies: ${cleanErrorText(v.error) || "verification failed"}. Make sure you are logged in to Gemini Enterprise in this browser and try again.`,
            matched: local.matched,
            verified: false,
          });
          return;
        }
        verified = true;
      }
      let added;
      try {
        added = client.addAccount(state, {
          label: typeof body.label === "string" ? body.label : "",
          setActive: true,
        });
      } catch (err) {
        sendJson(res, Number(err?.status) || 400, apiError(String(err?.message || err), "invalid_request_error", Number(err?.status) || 400));
        return;
      }
      const source = String(body.source || "api").slice(0, 40);
      console.log(
        `[gemini-enterprise-api] auth imported from ${source}: account=${added.id} ` +
          `(${added.created ? "new" : "updated"}), ${local.matched.length} cookies ` +
          `(${local.matched.join(", ")}), verified=${verified}, csesidx=${state.csesidx}, ` +
          `accounts=${added.accounts_count}`
      );
      sendJson(res, 200, {
        ok: true,
        authConfigured: true,
        verified,
        cookies: Object.keys(state.cookies),
        matched: local.matched,
        csesidx: state.csesidx,
        tenant_id: state.tenant_id,
        expires_at: state.expires_at || null,
        account_id: added.id,
        label: added.label,
        account_created: added.created,
        accounts_count: added.accounts_count,
      });
      return;
    }

    if (pathname === "/auth/status" && method === "GET") {
      if (!checkApiKey(req)) {
        sendJson(res, 401, apiError("Invalid or missing API key", "authentication_error", 401));
        return;
      }
      const auth = client.auth || emptyAuthState();
      const local = validateAuthState(auth);
      const accountStatus = client.publicStatus ? client.publicStatus() : null;
      sendJson(res, 200, {
        ok: true,
        authConfigured: local.ok,
        cookies: Object.keys(auth.cookies || {}),
        csesidx: auth.csesidx || DEFAULT_CSESIDX,
        tenant_id: auth.tenant_id || DEFAULT_TENANT_ID,
        expires_at: auth.expires_at || null,
        account_id: accountStatus?.active_account_id || null,
        accounts_count: accountStatus?.accounts_count ?? 0,
        accounts: accountStatus?.accounts || [],
      });
      return;
    }

    const isModels =
      method === "GET" && (pathname === "/v1/models" || pathname === "/models");
    const isChat =
      method === "POST" &&
      (pathname === "/v1/chat/completions" ||
        pathname === "/chat/completions");

    if (!isModels && !isChat) {
      sendJson(
        res,
        404,
        apiError(
          "Not found. Use GET /v1/models or POST /v1/chat/completions",
          "invalid_request_error",
          404
        )
      );
      return;
    }

    const webReq = await toWebRequest(req, res);

    if (!checkApiKey(req)) {
      sendJson(
        res,
        401,
        apiError(
          `Invalid or missing API key. Use "Authorization: Bearer <key>" with the key from ${API_KEY_FILE}`,
          "authentication_error",
          401
        )
      );
      return;
    }

    if (isModels) {
      await ensureAuth();
      let catalog;
      try {
        catalog = await client.fetchAvailableModels();
      } catch {
        catalog = undefined;
      }
      sendJson(res, 200, buildOpenAIModelsPayload(catalog));
      return;
    }

    const authCheck = await ensureAuth();
    if (!authCheck.ok) {
      sendJson(
        res,
        401,
        apiError(
          `Gemini Enterprise credentials missing or expired (${authCheck.missing.join(", ") || "no Google session cookies"}). ` +
            `Use the Gemini Enterprise Cookie Sync browser extension, run: node login.mjs --cookie "<Cookie header>" / --curl "<cURL>", ` +
            `or POST cookies to /auth/import (auth file: ${AUTH_FILE}). For browser CDP cookie sync, set GE_CDP_SYNC=1 and AIPASS_CDP_PORT.`,
          "authentication_error",
          401
        )
      );
      return;
    }

    let webRes;
    try {
      webRes = await handleChatCompletions(webReq, {
        client,
        sessions: getSessions(),
      });
    } catch (err) {
      sendJson(
        res,
        502,
        apiError(String(err?.message || err), "upstream_error", 502)
      );
      return;
    }
    await pipeWebResponse(res, webRes);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(
        res,
        500,
        apiError(
          `Internal server error: ${String(err?.message || err)}`,
          "server_error",
          500
        )
      );
    } else if (!res.writableEnded) {
      try {
        res.end();
      } catch {}
    }
    console.error(new Date().toISOString(), "request error", err?.stack || err);
  }
});

server.listen(PORT, HOST, () => {
  const authOk = validateAuthState(client.auth).ok;
  console.log(
    `[gemini-enterprise-api] listening on http://${HOST}:${PORT}/v1 ` +
      `(auth: ${authOk ? "configured" : "not configured"}, cdp_sync: ${CDP_SYNC ? "on" : "off"})`
  );
});

function shutdown(signal) {
  console.log(`[gemini-enterprise-api] ${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
