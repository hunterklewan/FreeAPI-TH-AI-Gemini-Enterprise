# Xshot standalone fork (hunterklewan)

This fork keeps the original upstream project intact on `main` and stores the
Xshot/Android standalone OpenAI-compatible server on the `xshot-standalone`
branch under `standalone/`.

## Branches
- `main` — mirror of `newbiexM/FreeAPI-TH-AI-Gemini-Enterprise` (upstream).
- `xshot-standalone` — upstream `main` + `standalone/` local server files.

## Local custom changes in standalone/src
- `discovery-engine.mjs`: sends `streamAssistRequest.generationSpec.modelId` when a
  model is requested (otherwise Google always used the default assistant model).
- `openai.mjs`: forwards `modelId` to the Discovery Engine client and reports usage
  from the full OpenCode request (`messages` + `tools`) rather than only the delta.
- No `#high` reasoning variant: the Discovery Engine API has no thinking-level field.

## Future upstream updates
1. Fetch upstream: `git fetch https://github.com/newbiexM/FreeAPI-TH-AI-Gemini-Enterprise.git main`
2. Merge/compare into `main`, then merge `main` into `xshot-standalone`.
3. Port relevant `magpie-plugin/src/*.mjs` changes into `standalone/src/*.mjs`
   while preserving the two custom changes above.
4. Run syntax checks/tests and restart the local server only when no request is active.

Never commit `.env`, API keys, cookies, or auth files. The fork and standalone
folder contain code only.
