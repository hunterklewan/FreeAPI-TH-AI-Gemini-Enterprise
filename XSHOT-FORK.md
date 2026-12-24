# Xshot standalone fork (hunterklewan)

Synced upstream base: `816f98d` (2026-12-23).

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

## Future upstream updates
1. `git fetch https://github.com/newbiexM/FreeAPI-TH-AI-Gemini-Enterprise.git main`
2. Merge `FETCH_HEAD` into `main` (keeps upstream changes + `standalone/`).
3. Port relevant `magpie-plugin/src/*.mjs` changes into `standalone/src/*.mjs`
   while preserving the custom changes above.
4. Run syntax checks/tests and restart the local server only when no request is active.

Never commit `.env`, API keys, cookies, or auth files. The fork contains code only.
