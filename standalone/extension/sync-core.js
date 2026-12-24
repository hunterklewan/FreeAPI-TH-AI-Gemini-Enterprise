(function (root) {
  "use strict";

  const TRACKED_COOKIES = new Set([
    "__Host-C_OSES",
    "__Secure-C_SES",
    "OSES",
    "CSES",
    "SAPISID",
    "SSID",
    "HSID",
    "APISID",
    "SID",
  ]);

  const COOKIE_QUERIES = [
    "https://gemini.google.com/",
    "https://accounts.google.com/",
    "https://www.google.com/",
    "https://vertexaisearch.cloud.google/",
    "https://aipass.go.th/",
    "https://de.aipass.net/",
  ];

  const TAB_PATTERNS = [
    "*://vertexaisearch.cloud.google/*",
    "*://aipass.go.th/*",
    "*://*.aipass.go.th/*",
    "*://de.aipass.net/*",
    "*://*.aipass.net/*",
  ];

  // Works with both callback-based chrome.* (Chromium) and promise-based
  // browser/chrome.* (Firefox).
  function callApi(owner, method, ...args) {
    return new Promise((resolve, reject) => {
      if (!owner || typeof owner[method] !== "function") {
        reject(new Error(`API ${method} not available`));
        return;
      }
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve(value);
      };
      const callback = (value) => {
        try {
          const lastError =
            root.chrome && root.chrome.runtime && root.chrome.runtime.lastError;
          if (lastError) finish(new Error(lastError.message || String(lastError)));
          else finish(null, value);
        } catch (err) {
          finish(err);
        }
      };
      try {
        const ret = owner[method](...args, callback);
        if (ret && typeof ret.then === "function") {
          ret.then((value) => finish(null, value), (err) => finish(err));
        }
      } catch (err) {
        finish(err);
      }
    });
  }

  function isRelevantCookie(cookie) {
    const name = String(cookie && cookie.name ? cookie.name : "");
    const value = cookie && cookie.value !== undefined ? String(cookie.value) : "";
    if (!name || !value) return false;
    if (TRACKED_COOKIES.has(name)) return true;
    const domain = String(cookie.domain || cookie.host || "");
    return domain.includes("vertexaisearch.cloud.google");
  }

  function sanitizeCookie(cookie) {
    return {
      name: String(cookie.name),
      value: String(cookie.value),
      domain: String(cookie.domain || cookie.host || ""),
      path: String(cookie.path || "/"),
      expirationDate:
        typeof cookie.expirationDate === "number"
          ? cookie.expirationDate
          : typeof cookie.expires === "number"
            ? cookie.expires
            : undefined,
      hostOnly: !!cookie.hostOnly,
      httpOnly: !!cookie.httpOnly,
      secure: !!cookie.secure,
      sameSite: cookie.sameSite || undefined,
    };
  }

  async function collectCookies(chromeApi) {
    const unique = new Map();
    for (const url of COOKIE_QUERIES) {
      let list = [];
      try {
        list = await callApi(chromeApi.cookies, "getAll", { url });
      } catch (_) {
        list = [];
      }
      for (const cookie of list || []) {
        if (!isRelevantCookie(cookie)) continue;
        const key = `${cookie.domain || ""}|${cookie.path || "/"}|${cookie.name}`;
        if (!unique.has(key)) unique.set(key, sanitizeCookie(cookie));
      }
    }
    return [...unique.values()];
  }

  const PARAM_HOST_RE = /(?:^|\.)(vertexaisearch\.cloud\.google|aipass\.go\.th|aipass\.net)$/i;

  function parseTabParams(tab) {
    const out = {};
    if (!tab || !tab.url) return out;
    try {
      const url = new URL(String(tab.url));
      if (!PARAM_HOST_RE.test(url.hostname)) return out;
      const csesidx = url.searchParams.get("csesidx");
      if (csesidx && /^\d+$/.test(csesidx)) out.csesidx = csesidx;
      const pathCid = url.pathname.match(/\/cid\/([^/?#]+)/i);
      const tenant =
        url.searchParams.get("cid") ||
        url.searchParams.get("configId") ||
        (pathCid ? pathCid[1] : "");
      if (tenant) out.tenant_id = tenant;
    } catch (_) {}
    return out;
  }

  async function findParamsFromTabs(chromeApi) {
    // Prefer the active normal tab, then the most recently accessed matching tab.
    // Never mix csesidx from an older background tab into the active account.
    const tabs = new Map();
    async function addTabs(query) {
      try {
        const list = await callApi(chromeApi.tabs, "query", query);
        for (const tab of list || []) {
          if (!tab || !tab.url) continue;
          const key = tab.id !== undefined ? String(tab.id) : tab.url;
          if (!tabs.has(key)) tabs.set(key, tab);
        }
      } catch (_) {}
    }
    await addTabs({ active: true, lastFocusedWindow: true });
    await addTabs({ active: true, currentWindow: true });
    await addTabs({ url: TAB_PATTERNS });
    let best = null;
    for (const tab of tabs.values()) {
      const parsed = parseTabParams(tab);
      if (!parsed.csesidx && !parsed.tenant_id) continue;
      const activeBonus = tab.active ? 1e15 : 0;
      const accessed = Number(tab.lastAccessed) || 0;
      const id = Number(tab.id) || 0;
      const score = activeBonus + accessed * 1000 + id;
      if (!best || score > best.score) best = { score, parsed };
    }
    return best ? best.parsed : {};
  }

  async function collectCredentialPayload(chromeApi) {
    const cookies = await collectCookies(chromeApi);
    const params = await findParamsFromTabs(chromeApi);
    const payload = {
      cookies,
      source: "browser-extension",
    };
    if (params.csesidx) payload.csesidx = params.csesidx;
    if (params.tenant_id) payload.tenant_id = params.tenant_id;
    return payload;
  }

  function summarizePayload(payload) {
    const cookies = Array.isArray(payload && payload.cookies) ? payload.cookies : [];
    const names = [...new Set(cookies.map((c) => c.name))].sort();
    const hasSession = names.some((name) =>
      ["__Secure-C_SES", "__Host-C_OSES", "CSES", "OSES", "SID"].includes(name)
    );
    return { names, hasSession, hasVertex: names.some((n) => n !== "") };
  }

  async function postCredentials(cfg, payload, fetchImpl) {
    const doFetch = fetchImpl || root.fetch;
    if (typeof doFetch !== "function") throw new Error("fetch not available");
    const base = String((cfg && cfg.serverUrl) || "http://127.0.0.1:8095").replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await doFetch(`${base}/auth/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${(cfg && cfg.apiKey) || ""}`,
        },
        body: JSON.stringify({
          ...payload,
          verify: !(cfg && cfg.verify === false),
        }),
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await response.json();
      } catch (_) {
        data = null;
      }
      if (!response.ok) {
        const message =
          (data && (data.error?.message || data.error || data.message)) ||
          `HTTP ${response.status}`;
        const err = new Error(String(message));
        err.status = response.status;
        err.data = data;
        throw err;
      }
      return data || {};
    } catch (err) {
      if (err && err.name === "AbortError") {
        throw new Error("เซิร์ฟเวอร์ Local ไม่ตอบกลับภายใน 25 วินาที");
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchAuthStatus(cfg, fetchImpl) {
    const doFetch = fetchImpl || root.fetch;
    const base = String((cfg && cfg.serverUrl) || "http://127.0.0.1:8095").replace(/\/+$/, "");
    const response = await doFetch(`${base}/auth/status`, {
      headers: { Authorization: `Bearer ${(cfg && cfg.apiKey) || ""}` },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  const api = {
    TRACKED_COOKIES,
    COOKIE_QUERIES,
    TAB_PATTERNS,
    callApi,
    isRelevantCookie,
    collectCookies,
    findParamsFromTabs,
    collectCredentialPayload,
    summarizePayload,
    postCredentials,
    fetchAuthStatus,
  };

  root.GESync = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
