(function () {
  "use strict";
  const statusEl = document.getElementById("status");
  const detailsEl = document.getElementById("details");
  const button = document.getElementById("syncBtn");
  const grantBtn = document.getElementById("grantBtn");
  const hintEl = document.getElementById("hint");
  const accountLabelEl = document.getElementById("accountLabel");

  const HOST_ORIGINS = [
    "http://127.0.0.1:8095/*",
    "http://localhost:8095/*",
    "https://*.google.com/*",
    "https://*.google.co.th/*",
    "https://vertexaisearch.cloud.google/*",
    "https://*.cloud.google/*",
    "https://aipass.go.th/*",
    "https://*.aipass.go.th/*",
    "https://de.aipass.net/*",
    "https://*.aipass.net/*"
  ];

  const baseConfig = Object.assign(
    { serverUrl: "http://127.0.0.1:8095", apiKey: "", verify: true },
    globalThis.GESYNC_CONFIG || {}
  );

  function setStatus(kind, title, message) {
    statusEl.className = `status ${kind}`;
    statusEl.textContent = "";
    const t = document.createElement("span");
    t.className = "title";
    t.textContent = title;
    statusEl.appendChild(t);
    statusEl.appendChild(document.createTextNode(message || ""));
  }

  async function loadConfig() {
    try {
      const stored = await globalThis.GESync.callApi(
        chrome.storage.local,
        "get",
        ["serverUrl", "apiKey", "verify"]
      );
      const cfg = Object.assign({}, baseConfig);
      if (stored && stored.serverUrl) cfg.serverUrl = String(stored.serverUrl);
      if (stored && stored.apiKey) cfg.apiKey = String(stored.apiKey);
      if (stored && typeof stored.verify === "boolean") cfg.verify = stored.verify;
      return cfg;
    } catch (_) {
      return baseConfig;
    }
  }

  function hasHostPermissions() {
    return new Promise((resolve) => {
      try {
        if (!chrome.permissions || !chrome.permissions.contains) return resolve(true);
        chrome.permissions.contains({ origins: HOST_ORIGINS }, (ok) => resolve(!!ok));
      } catch (_) {
        resolve(true);
      }
    });
  }

  function requestHostPermissions() {
    return new Promise((resolve) => {
      try {
        if (!chrome.permissions || !chrome.permissions.request) return resolve(false);
        chrome.permissions.request({ origins: HOST_ORIGINS }, (ok) => resolve(!!ok));
      } catch (_) {
        resolve(false);
      }
    });
  }

  function explainError(err, cfg) {
    const data = err && err.data;
    const missing = data && Array.isArray(data.missing) ? data.missing : [];
    const raw = String((err && err.message) || err || "ไม่ทราบสาเหตุ");
    if (missing.length) {
      return (
        "ยังไม่พบคุกกี้ที่จำเป็น: " +
        missing.join(", ") +
        "\nให้เปิด Gemini Enterprise / TH-AI Passport แล้วล็อกอินในเบราว์เซอร์นี้ก่อน จากนั้นกดซิงก์อีกครั้ง"
      );
    }
    if (/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION/i.test(raw)) {
      return (
        "ต่อเซิร์ฟเวอร์ Local ไม่ได้ กรุณาเช็กว่าเซิร์ฟเวอร์ทำงานอยู่ที่ " +
        ((cfg && cfg.serverUrl) || baseConfig.serverUrl) +
        "\n(รัน sh start.sh ในโฟลเดอร์ gemini-enterprise-api)"
      );
    }
    return raw;
  }

  async function syncNow() {
    let cfg = baseConfig;
    button.disabled = true;
    setStatus("warn", "กำลังดึงคุกกี้...", "อ่านคุกกี้จากเบราว์เซอร์และตรวจสอบกับ Google");
    detailsEl.textContent = "";
    try {
      cfg = await loadConfig();
      const payload = await globalThis.GESync.collectCredentialPayload(chrome);
      const label = accountLabelEl ? accountLabelEl.value.trim() : "";
      if (label) payload.label = label;
      try {
        if (chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ accountLabel: label });
        }
      } catch (_) {}
      const summary = globalThis.GESync.summarizePayload(payload);
      detailsEl.textContent =
        `พบคุกกี้ที่เกี่ยวข้อง: ${summary.names.length} รายการ` +
        (summary.names.length ? `\n${summary.names.join(", ")}` : "") +
        (summary.hasSession ? "" : "\nยังไม่พบ Session Cookie ของ Google");
      if (!summary.hasSession) {
        setStatus(
          "err",
          "ยังไม่ได้ล็อกอิน",
          "ไม่พบ __Secure-C_SES / __Host-C_OSES / SID\nให้ล็อกอิน Gemini Enterprise หรือ TH-AI Passport ในเบราว์เซอร์นี้ก่อน แล้วเปิด extension นี้อีกครั้ง"
        );
        return;
      }
      setStatus("warn", "กำลังส่งเข้าเซิร์ฟเวอร์...", "ตรวจสอบคุกกี้กับ Google Discovery Engine");
      const result = await globalThis.GESync.postCredentials(cfg, payload);
      const names = Array.isArray(result.cookies) ? result.cookies : summary.names;
      const action = result.account_created === false ? "อัปเดตบัญชีเดิม" : "เพิ่มบัญชีใหม่";
      setStatus(
        "ok",
        "ซิงก์สำเร็จ ✓",
        "เซิร์ฟเวอร์ Local รับคุกกี้แล้ว" +
          (result.verified ? " และตรวจสอบกับ Google ผ่าน" : "") +
          `\n${action}: ${result.label || result.account_id || "-"}` +
          `\nบัญชีในพูล: ${result.accounts_count ?? "-"}` +
          `\nคุกกี้: ${names.join(", ") || "-"}`
      );
      detailsEl.textContent =
        `account_id: ${result.account_id || "-"}\n` +
        `csesidx: ${result.csesidx || "-"}\n` +
        `tenant_id: ${result.tenant_id || "-"}\n` +
        `หมดอายุ: ${result.expires_at || "ตามเซสชัน"}`;
      hintEl.textContent = "สลับบัญชี Google/Vertex ในเบราว์เซอร์แล้วกดซิงก์ซ้ำเพื่อเพิ่มบัญชีอื่นเข้าพูล";
      if (result.account_created !== false) {
        // Do not carry the previous account's label/input into the next account.
        if (accountLabelEl) accountLabelEl.value = "";
        try {
          if (chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove("accountLabel");
          }
        } catch (_) {}
      }
    } catch (err) {
      setStatus("err", "ซิงก์ไม่สำเร็จ", explainError(err, cfg));
    } finally {
      button.disabled = false;
    }
  }

  async function init() {
    try {
      if (chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(["accountLabel"], (stored) => {
          if (stored && stored.accountLabel && accountLabelEl && !accountLabelEl.value) {
            accountLabelEl.value = String(stored.accountLabel);
          }
        });
      }
    } catch (_) {}
    if (!(await hasHostPermissions())) {
      setStatus(
        "warn",
        "ต้องอนุญาตสิทธิ์ก่อน",
        "Firefox ต้องให้สิทธิ์อ่านคุกกี้ก่อน จึงจะดึงคุกกี้จากเบราว์เซอร์นี้ได้\nกดปุ่มด้านล่างแล้วเลือก “อนุญาต”"
      );
      grantBtn.hidden = false;
      hintEl.textContent = "หลังอนุญาตแล้ว ระบบจะซิงก์คุกกี้ให้อัตโนมัติทันที";
      return;
    }
    await syncNow();
  }

  button.addEventListener("click", syncNow);
  grantBtn.addEventListener("click", async () => {
    grantBtn.disabled = true;
    const granted = await requestHostPermissions();
    grantBtn.disabled = false;
    if (!granted) {
      setStatus("err", "ยังไม่ได้อนุญาต", "ต้องอนุญาตสิทธิ์อ่านคุกกี้จึงจะซิงก์ได้");
      return;
    }
    grantBtn.hidden = true;
    hintEl.textContent = "ต้องล็อกอิน Gemini Enterprise / TH-AI Passport ในเบราว์เซอร์นี้ก่อน";
    await syncNow();
  });
  init();
})();
