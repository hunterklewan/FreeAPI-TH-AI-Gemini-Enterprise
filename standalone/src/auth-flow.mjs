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
import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, posix } from "node:path"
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

/** Locate a supported Chromium browser without requiring a runtime dependency. */
export function detectChromiumBrowser({ platform = process.platform, env = process.env, exists = existsSync, which = null } = {}) {
  const find = which || ((name) => {
    const result = spawnSync(platform === "win32" ? "where" : "which", [name], { encoding: "utf8", windowsHide: true })
    return result.status === 0 ? result.stdout.trim().split(/\r?\n/)[0] || null : null
  })
  const pathOverride = env.AIPASS_BROWSER_PATH
  if (pathOverride) return { kind: "executable", path: pathOverride, name: basename(pathOverride).replace(/\.(exe|app)$/i, "") || "Custom browser" }

  const appOverride = env.AIPASS_BROWSER_APP
  if (appOverride) {
    if (platform === "darwin") return { kind: "macos-app", path: appOverride, name: basename(appOverride, ".app") }
    const path = find(appOverride)
    return { kind: "executable", path: path || appOverride, name: basename(appOverride).replace(/\.exe$/i, "") }
  }

  if (platform === "darwin") {
    const apps = ["Google Chrome", "Brave Browser", "Microsoft Edge", "Chromium", "Arc", "Vivaldi", "Opera"]
    for (const name of apps) {
      for (const path of [posix.join("/Applications", `${name}.app`), posix.join(env.HOME || homedir(), "Applications", `${name}.app`)]) {
        if (exists(path)) return { kind: "macos-app", path, name }
      }
    }
    return null
  }

  const binaries = [
    ["google-chrome", "Google Chrome"], ["google-chrome-stable", "Google Chrome"],
    ["brave-browser", "Brave"], ["brave", "Brave"], ["microsoft-edge", "Microsoft Edge"],
    ["msedge", "Microsoft Edge"], ["chromium", "Chromium"], ["chromium-browser", "Chromium"],
    ["arc", "Arc"], ["vivaldi", "Vivaldi"], ["opera", "Opera"],
  ]
  if (platform === "win32") {
    const bases = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean)
    const windowsApps = [
      ["Google/Chrome/Application/chrome.exe", "Google Chrome"], ["BraveSoftware/Brave-Browser/Application/brave.exe", "Brave"],
      ["Microsoft/Edge/Application/msedge.exe", "Microsoft Edge"], ["Chromium/Application/chrome.exe", "Chromium"],
      ["Vivaldi/Application/vivaldi.exe", "Vivaldi"], ["Opera/launcher.exe", "Opera"], ["Programs/Arc/Arc.exe", "Arc"],
    ]
    for (const base of bases) for (const [relative, name] of windowsApps) {
      const path = join(base, relative)
      if (exists(path)) return { kind: "executable", path, name }
    }
  }
  for (const [binary, name] of binaries) {
    const path = find(binary)
    if (path) return { kind: "executable", path, name }
  }
  return null
}

/** Build an OS-specific launch command for CDP or the default-browser fallback. */
export function buildLaunchCommand(browser, { url, port, profile, platform = process.platform }) {
  if (!browser) {
    if (platform === "darwin") return { mode: "fallback", command: "open", args: [url] }
    if (platform === "win32") return { mode: "fallback", command: "cmd", args: ["/c", "start", "", url] }
    return { mode: "fallback", command: "xdg-open", args: [url] }
  }
  const flags = [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, url]
  if (browser.kind === "macos-app") return { mode: "cdp", command: "open", args: ["-na", browser.path, "--args", ...flags] }
  return { mode: "cdp", command: browser.path, args: flags }
}

/** Open the sign-in page in an isolated CDP browser, or the OS default browser. */
export async function launchLoginBrowser({ platform = process.platform, env = process.env, exists, which, spawnImpl = spawn } = {}) {
  const profile = join(homedir(), ".config", "magpie", "gemini-enterprise-browser")
  if (await cdpAlive()) {
    await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(AIPASS_GE_OPEN_URL)}`, { method: "PUT" }).catch(() => {})
    return { mode: "cdp-existing" }
  }
  const browser = detectChromiumBrowser({ platform, env, exists, which })
  const launch = buildLaunchCommand(browser, { url: AIPASS_GE_OPEN_URL, port: CDP_PORT, profile, platform })
  spawnImpl(launch.command, launch.args, { detached: true, stdio: "ignore", windowsHide: true }).unref()
  return { mode: launch.mode, browser: browser?.name }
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
        const launched = await launch()
        if (launched?.mode === "fallback") {
          return {
            type: "failed",
            error: `The default browser opened without CDP support. Sign in, then run magpie plugin login gemini-enterprise api and paste the Cookie header, cURL command, or credential JSON.`,
          }
        }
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
