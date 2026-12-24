/**
 * Gemini Enterprise model catalog and Magpie/OpenCode model metadata helpers.
 */

export const PROVIDER_ID = "gemini-enterprise"
export const PROVIDER_NAME = "Google Gemini Enterprise (TH-AI)"
export const NPM_ADAPTER = "@ai-sdk/openai-compatible"
export const DEFAULT_MODEL_ID = "gemini-3.8-flash"

const MODEL_PREFIXES = [
  "freeapi-th-ai-gemini-enterprise/",
  "freeapi/",
  "th-ai/",
  "gemini-enterprise/",
  "aipass-gemini-enterprise/",
  "gemini/",
  "aipass/",
]

/**
 * @typedef {Object} ModelSpec
 * @property {string} id
 * @property {string} displayName
 * @property {string} description
 * @property {string[]} thinkingLevels
 * @property {string} defaultThinkingLevel
 * @property {number} contextLimit
 * @property {number} outputLimit
 */

/** @type {ModelSpec[]} */
export const GEMINI_ENTERPRISE_MODELS = [
  {
    id: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    description:
      "Gemini 4 Carbon: Strongest reasoning model for complex software engineering and multimodal knowledge work",
    thinkingLevels: ["low", "medium", "high"],
    defaultThinkingLevel: "high",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    description:
      "Gemini 4 Neon: Balanced frontier intelligence and speed with extended thinking",
    thinkingLevels: ["low", "medium", "high", "max"],
    defaultThinkingLevel: "medium",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-4-hydrogen",
    displayName: "Gemini 4 Hydrogen",
    description:
      "Gemini 4 Hydrogen: Fast agentic execution with low latency and extended thinking",
    thinkingLevels: ["low", "medium", "high", "max"],
    defaultThinkingLevel: "medium",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-4-argon",
    displayName: "Gemini 4 Argon",
    description:
      "Gemini 4 Argon: High-speed, cost-efficient reasoning & multi-step agentic workflows",
    thinkingLevels: ["low", "medium", "high"],
    defaultThinkingLevel: "high",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    description:
      "Gemini Enterprise Default: Fast daily driver with 1M context and tool precision",
    thinkingLevels: ["low", "medium", "high"],
    defaultThinkingLevel: "low",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-3.5-flash",
    displayName: "Gemini 3.5 Flash",
    description: "Gemini Enterprise Balanced: Fast and stable general analysis",
    thinkingLevels: ["low", "medium", "high"],
    defaultThinkingLevel: "low",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-3.5-flash-lite",
    displayName: "Gemini 3.5 Flash Lite",
    description:
      "Gemini Enterprise Ultra-Fast: Lowest overhead and immediate responses",
    thinkingLevels: ["low", "medium", "high"],
    defaultThinkingLevel: "low",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
  {
    id: "gemini-3.1-pro-preview",
    displayName: "Gemini 3.1 Pro Preview",
    description:
      "Gemini Enterprise Pro: Deep math, complex debugging, and advanced coding",
    thinkingLevels: ["low", "medium", "high", "max"],
    defaultThinkingLevel: "medium",
    contextLimit: 1048576,
    outputLimit: 65536,
  },
]

/**
 * Format a model ID into a human-readable display name.
 * @param {string} id
 * @returns {string}
 */
function formatDisplayName(id) {
  return String(id || "")
    .split("-")
    .filter(Boolean)
    .map((part) => {
      if (/^[0-9.]+$/.test(part)) return part
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(" ")
}

/**
 * Build a default ModelSpec for a dynamically discovered model ID.
 * @param {string} id
 * @returns {ModelSpec}
 */
export function defaultModelSpec(id) {
  const normalized = String(id || "").trim().toLowerCase()
  const displayName = formatDisplayName(normalized)
  const isHighTier =
    normalized.startsWith("gemini-4-") ||
    normalized.includes("pro") ||
    normalized.includes("argon")
  return {
    id: normalized,
    displayName,
    description: `Gemini Enterprise: ${displayName}`,
    thinkingLevels: isHighTier
      ? ["low", "medium", "high", "max"]
      : ["low", "medium", "high"],
    defaultThinkingLevel: isHighTier ? "medium" : "low",
    contextLimit: 1048576,
    outputLimit: 65536,
  }
}

/**
 * Extract enabled models from Gemini Enterprise portal HTML (`modelConfigs`).
 * @param {string} html
 * @returns {ModelSpec[]}
 */
export function parseModelsFromPortalHtml(html) {
  const text = String(html || "")
  if (!text) return []

  const match = text.match(/(?:\\"|")modelConfigs(?:\\"|")\s*:\s*\{([\s\S]*?)\}/)
  if (!match) return []

  const body = match[1].replace(/\\"/g, '"').replace(/\\n/g, " ")
  const models = []
  const seen = new Set()
  const entryRe = /"([a-z0-9._-]+)"\s*:\s*"(MODEL_ENABLED|MODEL_DISABLED)"/gi
  let m
  while ((m = entryRe.exec(body)) !== null) {
    const id = m[1].toLowerCase()
    const state = m[2].toUpperCase()
    if (state !== "MODEL_ENABLED" || seen.has(id)) continue
    seen.add(id)
    models.push(defaultModelSpec(id))
  }
  return models
}

/**
 * Merge dynamically discovered models with the static catalog.
 * Known models keep their rich static metadata; newly discovered models get default metadata.
 * @param {ModelSpec[]} dynamicModels
 * @param {ModelSpec[]} [staticModels]
 * @returns {ModelSpec[]}
 */
export function mergeModels(dynamicModels, staticModels = GEMINI_ENTERPRISE_MODELS) {
  const staticById = new Map(staticModels.map((m) => [m.id, m]))
  /** @type {ModelSpec[]} */
  const merged = []
  const seen = new Set()

  for (const m of staticModels) {
    seen.add(m.id)
    merged.push(m)
  }
  for (const m of dynamicModels || []) {
    const id = String(m?.id || "").trim().toLowerCase()
    if (!id || seen.has(id)) continue
    seen.add(id)
    merged.push(staticById.get(id) ?? defaultModelSpec(id))
  }
  return merged
}

/**
 * Strip known provider prefixes from a model ID.
 * @param {string} modelId
 * @returns {string}
 */
export function normalizeModelId(modelId) {
  let normalized = String(modelId || "").trim().toLowerCase()
  for (const prefix of MODEL_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      normalized = normalized.slice(prefix.length)
      break
    }
  }
  return normalized
}

/**
 * Strip known provider prefixes and resolve to a canonical model spec.
 * @param {string} modelId
 * @param {ModelSpec[]} [catalog]
 * @returns {ModelSpec}
 */
export function resolveModel(modelId, catalog = GEMINI_ENTERPRISE_MODELS) {
  const list = Array.isArray(catalog) && catalog.length > 0 ? catalog : GEMINI_ENTERPRISE_MODELS
  const normalized = normalizeModelId(modelId)
  return (
    list.find((m) => m.id === normalized) ??
    list.find((m) => m.id === DEFAULT_MODEL_ID) ??
    list[0]
  )
}

/**
 * Convert catalog into Magpie/OpenCode `provider.models` record map.
 * @param {ModelSpec[]} [catalog]
 * @returns {Record<string, any>}
 */
export function buildMagpieModels(catalog = GEMINI_ENTERPRISE_MODELS) {
  const list = Array.isArray(catalog) && catalog.length > 0 ? catalog : GEMINI_ENTERPRISE_MODELS
  /** @type {Record<string, any>} */
  const out = {}
  for (const m of list) {
    out[m.id] = {
      id: m.id,
      name: m.displayName,
      description: m.description,
      npm: NPM_ADAPTER,
      api: {
        id: m.id,
        npm: NPM_ADAPTER,
        url: "https://gemini-enterprise.local/v1",
      },
      limit: {
        context: m.contextLimit,
        output: m.outputLimit,
      },
      reasoning: m.thinkingLevels.length > 0,
      tool_call: true,
      variants: Object.fromEntries(m.thinkingLevels.map((lvl) => [lvl, {}])),
      modalities: {
        input: ["text"],
        output: ["text"],
      },
    }
  }
  return out
}

/**
 * OpenAI `/v1/models` payload.
 */
export function buildOpenAIModelsPayload(catalog = GEMINI_ENTERPRISE_MODELS) {
  const list = Array.isArray(catalog) && catalog.length > 0 ? catalog : GEMINI_ENTERPRISE_MODELS
  return {
    object: "list",
    data: list.map((m) => ({
      id: m.id,
      object: "model",
      owned_by: "google-gemini-enterprise",
      name: m.displayName,
      description: m.description,
      capabilities: {
        reasoning: m.thinkingLevels.length > 0,
        thinking_levels: m.thinkingLevels,
        default_thinking_level: m.defaultThinkingLevel,
      },
    })),
  }
}
