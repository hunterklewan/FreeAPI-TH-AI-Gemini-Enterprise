/**
 * Magpie OAuth/session-sync login flow for Gemini Enterprise.
 * Verifies synced cookies live against Google Discovery Engine before reporting success.
 */

import {
  AIPASS_GE_OPEN_URL,
  serializeAuthState,
  syncFromCDP,
  validateAuthState,
  verifyDiscoveryEngineAuth,
} from "./auth.mjs"
import { spawn } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { PROVIDER_ID } from "./models.mjs"

const CDP_PORT = Number(process.env.AIPASS_CDP_PORT || 9222)

async function cdpAlive() {
  try {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, { signal: AbortSignal.timeout(1500) })
    return r.ok
  } catch {
    return false
  }
}

/** Open Brave (dedicated profile, CDP on :9222) at the sign-in page unless CDP is already up. */
export async function launchLoginBrowser() {
  const profile = join(homedir(), ".config", "magpie", "gemini-enterprise-browser")
  if (await cdpAlive()) {
    // Existing CDP browser: just open the sign-in page in a new tab.
    await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(AIPASS_GE_OPEN_URL)}`, { method: "PUT" }).catch(() => {})
    return
  }
  const app = process.env.AIPASS_BROWSER_APP || "Brave Browser"
  spawn(
    "open",
    ["-na", app, "--args", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, AIPASS_GE_OPEN_URL],
    { detached: true, stdio: "ignore" }
  ).unref()
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Build the authorization response for Magpie's `oauth` login method.
 * Reuses a verified live session; otherwise opens a browser and waits for the user to sign in.
 * Stale sessions (e.g. old Keychain cookies) are never accepted.
 */
export async function createCdpAuthorization({
  sync = (opts = {}) => syncFromCDP({ fallbackKeychain: opts.fallbackKeychain ?? true }),
  verify = (state) => verifyDiscoveryEngineAuth(state),
  launch = launchLoginBrowser,
  pollMs = 2000,
  timeoutMs = 300000,
} = {}) {
  const succeed = (state) => ({ type: "success", key: serializeAuthState(state), provider: PROVIDER_ID })

  const attempt = async (opts) => {
    const state = await sync(opts)
    if (!state || !validateAuthState(state).ok) return { error: "No Google Discovery Engine session found." }
    const check = await verify(state)
    return check.ok
      ? { state }
      : { error: check.error || "Synced Google Discovery Engine session has expired (EXPIRED_SIGN_IN)." }
  }

  const first = await attempt({ fallbackKeychain: true })
  if (first.state) {
    return {
      url: "",
      instructions: "Google Discovery Engine session verified and synced.",
      method: "auto",
      callback: async () => succeed(first.state),
    }
  }

  return {
    url: "",
    instructions:
      `${first.error} Opening a browser — sign in to Google there (${AIPASS_GE_OPEN_URL}); ` +
      "it is detected automatically, nothing to paste.",
    method: "auto",
    callback: async () => {
      let lastError = first.error
      try {
        await launch()
      } catch (err) {
        lastError = `Could not open browser: ${err?.message || err}`
      }
      const deadline = Date.now() + timeoutMs
      do {
        const r = await attempt({ fallbackKeychain: false })
        if (r.state) return succeed(r.state)
        if (r.error !== "No Google Discovery Engine session found.") lastError = r.error
        await sleep(pollMs)
      } while (Date.now() < deadline)
      return { type: "failed", error: `Sign-in not completed in time. Last status: ${lastError}` }
    },
  }
}
