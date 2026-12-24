import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** Write a debug record when GE_DEBUG=1 (never includes credentials). */
export function debugDump(label, data) {
  if (process.env.GE_DEBUG !== "1") return
  try {
    const dir = join(homedir(), ".config", "magpie", "ge-debug")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${Date.now()}-${label}.json`), JSON.stringify(data, null, 2))
  } catch {
    // debug must never break requests
  }
}
