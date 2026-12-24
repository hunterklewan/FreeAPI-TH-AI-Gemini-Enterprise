/**
 * Tool catalog: compact prompt rendering and call validation against OpenAI tool schemas.
 */

function findTool(tools, name) {
  return (tools || []).find((t) => t?.function?.name === name)
}

function typeOk(value, type) {
  if (!type) return true
  const types = Array.isArray(type) ? type : [type]
  return types.some((t) => {
    switch (t) {
      case "string": return typeof value === "string"
      case "integer": return Number.isInteger(value)
      case "number": return typeof value === "number"
      case "boolean": return typeof value === "boolean"
      case "array": return Array.isArray(value)
      case "object": return value && typeof value === "object" && !Array.isArray(value)
      case "null": return value === null
      default: return true
    }
  })
}

function normName(n) {
  return String(n || "").toLowerCase().replace(/[^a-z0-9]/g, "")
}

function coerce(value, type) {
  const types = Array.isArray(type) ? type : type ? [type] : []
  if (types.length === 0 || typeOk(value, type)) return value
  for (const t of types) {
    if (t === "string" && (typeof value === "number" || typeof value === "boolean")) return String(value)
    if ((t === "integer" || t === "number") && typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))) {
      const n = Number(value)
      if (t === "number" || Number.isInteger(n)) return n
    }
    if (t === "boolean" && (value === "true" || value === "false")) return value === "true"
  }
  return value
}

const META_DEFAULTS = {
  toolsummary: "Tool call",
  toolaction: "Tool call",
  waitforprevioustools: false,
}

/**
 * Lenient validation + normalization. Only an unknown tool is rejected (after case/punctuation
 * normalization). Missing required args pass through (the host validates them); known metadata
 * args are defaulted; scalar types are coerced.
 * @returns {{ ok: boolean, name?: string, args?: Record<string, any>, error?: string }}
 */
export function validateCall(name, args, tools) {
  let tool = findTool(tools, name)
  if (!tool) {
    const want = normName(name)
    tool = (tools || []).find((t) => normName(t?.function?.name) === want)
  }
  if (!tool) return { ok: false, error: `Unknown tool "${name}"` }
  const schema = tool.function.parameters || {}
  const props = schema.properties || {}
  const out = { ...(args && typeof args === "object" ? args : {}) }
  for (const [key, value] of Object.entries(out)) {
    if (props[key]) out[key] = coerce(value, props[key].type)
  }
  for (const key of schema.required || []) {
    if (out[key] !== undefined) continue
    const d = META_DEFAULTS[normName(key)]
    if (d !== undefined) out[key] = d
  }
  return { ok: true, name: tool.function.name, args: out }
}

function words(s) {
  return new Set(String(s || "").toLowerCase().split(/[^a-z0-9ก-๙]+/).filter((w) => w.length > 2))
}

const TOOL_TEXT_CACHE_MAX = 1024
/** @type {Map<string, { words: Set<string>, description: string }>} */
const toolTextCache = new Map()

function getToolText(fn) {
  const key = `${fn.name}\u0000${fn.description}\u0000${typeof fn.description}`
  let cached = toolTextCache.get(key)
  if (!cached) {
    if (toolTextCache.size >= TOOL_TEXT_CACHE_MAX) toolTextCache.clear()
    cached = {
      words: words(`${fn.name} ${fn.description}`.replace(/_/g, " ")),
      description: String(fn.description || "").split(/(?<=[.!?])\s/)[0].slice(0, 200),
    }
    toolTextCache.set(key, cached)
  }
  return cached
}

/** Number of cached tool text entries. */
export function toolTextCacheSize() {
  return toolTextCache.size
}

function score(tool, queryWords) {
  const hay = getToolText(tool.function || {}).words
  let n = 0
  for (const w of queryWords) if (hay.has(w)) n++
  return n
}

/**
 * Render tools as compact JSON lines. The most relevant `fullSchemaCount` tools keep full
 * parameter schemas (ranked first); the rest keep name + first-sentence description only.
 */
export function compactCatalog(tools, queryText = "", { fullSchemaCount = 12 } = {}) {
  const q = words(queryText)
  const ranked = (tools || [])
    .filter((t) => t?.function?.name)
    .map((t, i) => ({ t, i, s: score(t, q) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
  return ranked
    .map(({ t }, rank) => {
      const fn = t.function
      const desc = getToolText(fn).description
      return JSON.stringify(
        rank < fullSchemaCount
          ? { name: fn.name, description: desc, parameters: fn.parameters || {} }
          : { name: fn.name, description: desc }
      )
    })
    .join("\n")
}
