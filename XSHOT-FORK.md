# Xshot standalone fork (hunterklewan)

Synced upstream base: `816f98d` (2026-12-23). Xshot standalone server version: `1.0.6`.

This fork tracks `newbiexM/FreeAPI-TH-AI-Gemini-Enterprise` and adds the
Xshot/Android standalone OpenAI-compatible server under `standalone/` on `main`
(also available as branch `xshot-standalone`).

## Layout
- Upstream code (`magpie-plugin/`, docs, tests, etc.) is unchanged.
- `standalone/` — local Node OpenAI-compatible server snapshot in use on Android/OpenCode.

## Local custom changes in standalone/src
- `discovery-engine.mjs`: sends `streamAssistRequest.generationSpec.modelId` when a
  model is requested (otherwise Google always used the default assistant model).
- `openai.mjs`: forwards `modelId` to the Discovery Engine client and reports usage
  from the full OpenCode request (`messages` + `tools`) rather than only the delta.
- No `#high` reasoning variant: the Discovery Engine API has no thinking-level field.
- `account-pool.mjs` + `server.mjs`: multi-account cookie pool (up to 12, mode-600
  `.gemini_enterprise_accounts.json`), automatic rotation on HTTP 429/401, active
  account synced to the legacy auth file, unique labels/status via `/auth/status`.
  The most recently synced account becomes active immediately; existing chats switch
  to it with a full-history bootstrap without restarting the server. Re-syncing the
  same account updates cookies/label and clears its exhausted state.
- `openai.mjs`: on account switch mid-conversation, sends a full-history bootstrap
  to the new account instead of a delta; usage remains estimated from full messages/tools.
- `standalone/extension/`: sanitized cookie-sync extension v1.1.1 (no config.js or API key;
  use `config.example.js` as template). It auto-syncs when the popup opens, picks the
  active Vertex/TH-AI Passport tab, labels accounts (unique suffix on duplicates), and
  posts to `/auth/import` for pool growth.

## Future upstream updates
1. `git fetch https://github.com/newbiexM/FreeAPI-TH-AI-Gemini-Enterprise.git main`
2. Merge `FETCH_HEAD` into `main` (keeps upstream changes + `standalone/`).
3. Port relevant `magpie-plugin/src/*.mjs` changes into `standalone/src/*.mjs`
   while preserving the custom changes above.
4. Run syntax checks/tests and restart the local server only when no request is active.

Never commit `.env`, API keys, cookies, or auth files. The fork contains code only.
