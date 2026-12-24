/**
 * OpenAI Chat Completions adapter backed by DiscoveryEngineClient,
 * StreamInterceptor, and SessionStore.
 */

import { randomUUID } from "node:crypto"
import { GEMINI_ENTERPRISE_MODELS, normalizeModelId, resolveModel } from "./models.mjs"
import {
  bootstrapPrompt,
  deltaPrompt,
  extractToolNames,
  isRefusalText,
  refusalPossible,
} from "./prompting.mjs"
import { StreamInterceptor } from "./streaming.mjs"
import { validateCall } from "./tool-catalog.mjs"
import { debugDump } from "./debug.mjs"
import { SessionQueue } from "./queue.mjs"

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504])
const DEFAULT_HEARTBEAT_MS = 15000
const DEFAULT_RETRY_DELAY_MS = 1000
const DEFAULT_MAX_RETRIES = 2

function argumentError(value, schema, path = "arguments") {
  if (!schema || typeof schema !== "object") return null
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
  const matches = type => type === "null" ? value === null
    : type === "array" ? Array.isArray(value)
    : type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value)
    : type === "integer" ? Number.isInteger(value)
    : type === "number" ? typeof value === "number" && Number.isFinite(value)
    : typeof value === type
  if (types.length && !types.some(matches)) return `${path} has an invalid type`
  if (Array.isArray(schema.enum) && !schema.enum.some(v => JSON.stringify(v) === JSON.stringify(value))) return `${path} is not an allowed value`
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) return `${path}.${key} is required`
    for (const [key, child] of Object.entries(schema.properties || {})) {
      if (!Object.hasOwn(value, key)) continue
      const error = argumentError(value[key], child, `${path}.${key}`)
      if (error) return error
    }
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i++) {
      const error = argumentError(value[i], schema.items, `${path}[${i}]`)
      if (error) return error
    }
  }
  return null
}

/** @type {WeakMap<object, SessionQueue>} */
const sessionQueues = new WeakMap()

function queueFor(sessions) {
  let q = sessionQueues.get(sessions)
  if (!q) {
    q = new SessionQueue()
    sessionQueues.set(sessions, q)
  }
  return q
}

function estimateTokens(text) {
  const s = String(text || "")
  return s.length === 0 ? 0 : Math.ceil(s.length / 3.5)
}

function buildUsage(messages, tools, completionText) {
  // Report the whole request context OpenCode sent, not just the delta
  // forwarded upstream. Otherwise the client sees ~3k tokens every turn.
  const promptText = `${JSON.stringify(messages ?? [])}\n${JSON.stringify(tools ?? [])}`
  const prompt_tokens = estimateTokens(promptText)
  const completion_tokens = estimateTokens(completionText)
  return { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens }
}

function isRetryableError(err) {
  const status = Number(err?.status)
  return RETRYABLE_STATUSES.has(status)
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error("Aborted"))
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new Error("Aborted"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener?.("abort", onAbort, { once: true })
  })
}

function formatSseEvent(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`
}

function makeCompletionId() {
  return `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`
}

/**
 * Handle an OpenAI-compatible `POST /v1/chat/completions` request.
 * @param {Request} request
 * @param {{ client: import('./discovery-engine.mjs').DiscoveryEngineClient, sessions: import('./sessions.mjs').SessionStore }} deps
 * @returns {Promise<Response>}
 */
export async function handleChatCompletions(
  request,
  {
    client,
    sessions,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
  }
) {
  let body
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { error: { message: "Invalid JSON request body", type: "invalid_request_error" } },
      { status: 400 }
    )
  }

  const messages = Array.isArray(body?.messages) ? body.messages : []
  if (messages.length === 0) {
    return Response.json(
      { error: { message: "messages must be a non-empty array", type: "invalid_request_error" } },
      { status: 400 }
    )
  }

  const requested = normalizeModelId(body?.model)
  const known = !requested || GEMINI_ENTERPRISE_MODELS.some(m => m.id === requested)
  if (known) client?.refreshModelsInBackground?.()
  const catalog = known ? client?.cachedModels?.() : typeof client?.fetchAvailableModels === "function"
    ? await client.fetchAvailableModels(request.signal) : undefined
  const model = resolveModel(body?.model || "", catalog)
  const declaredTools = Array.isArray(body?.tools) ? body.tools : []
  const chosenName = typeof body?.tool_choice === "object" ? body.tool_choice?.function?.name : null
  const tools = body?.tool_choice === "none" ? [] : chosenName
    ? declaredTools.filter(t => t?.function?.name === chosenName) : declaredTools
  const requireTool = body?.tool_choice === "required" || Boolean(chosenName)
  if ((chosenName && !tools.length) || (body?.tool_choice === "required" && !tools.length)) {
    return Response.json({ error: { message: "Requested tool is unavailable", type: "invalid_request_error" } }, { status: 400 })
  }
  const allowedTools = extractToolNames(tools)
  const isStream = Boolean(body?.stream)
  const explicitSession =
    request.headers.get("x-session-id") ||
    request.headers.get("x-conversation-id") ||
    body?.user ||
    null

  const sessionKey = sessions.deriveKey(messages, explicitSession)
  const completionId = makeCompletionId()
  const created = Math.floor(Date.now() / 1000)
  const queue = queueFor(sessions)

  if (!isStream) {
    try {
      return await queue.run(sessionKey, async () => {
        request.signal.throwIfAborted()
        const prepared = sessions.prepare(sessionKey, messages, model.id)
        const fullPrompt = bootstrapPrompt(messages, tools)
        const basePrompt = prepared.isBootstrap
          ? fullPrompt
          : deltaPrompt(prepared.tailMessages, tools)
        const response = await handleNonStreaming({
          client,
          sessions,
          sessionKey,
          conversationId: prepared.conversationId || "",
          prompt: basePrompt,
          fullPrompt,
          modelId: model.id,
          messages,
          allowedTools,
          tools,
          requireTool,
          completionId,
          created,
          signal: request.signal,
          retryDelayMs,
          maxRetries,
        })
        if (!response.ok) sessions.invalidate(sessionKey)
        return response
      }, request.signal)
    } catch (err) {
      if (request.signal?.aborted || err?.name === "AbortError") {
        return Response.json({ error: { message: "Request aborted", type: "request_cancelled" } }, { status: 499 })
      }
      throw err
    }
  }

  return handleStreaming({
    client,
    sessions,
    queue,
    sessionKey,
    modelId: model.id,
    messages,
    allowedTools,
    tools,
    requireTool,
    completionId,
    created,
    signal: request.signal,
    heartbeatMs,
    retryDelayMs,
    maxRetries,
  })
}

const NO_CALL_ERROR = "[gemini-enterprise: no valid tool call after repair attempt"

function repairPrompt(reasons) {
  const why = reasons.length > 0 ? reasons.join("; ") : "the reply was empty"
  return (
    `Your previous reply was invalid: ${why}.\n` +
    "Reply again now with ONLY one or more valid tool calls in exactly this form, using tool names and " +
    "required arguments from the tool list:\n" +
    '<tool_call>{"name":"tool_name","arguments":{}}</tool_call>\n' +
    "If no tool is needed, give the final answer in plain text instead."
  )
}

/**
 * Run one model turn (with refusal retry + one tool-call repair pass), reporting through `sink`.
 * sink: { thought(s), text(s), calls(arr), started() }
 * @returns {Promise<string>} active Discovery Engine session name
 */
async function generate({
  client,
  conversationId,
  prompt,
  fullPrompt,
  modelId,
  tools,
  requireTool = false,
  allowedTools,
  signal,
  sink,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
}) {
  const validate = (name, args) => {
    const checked = validateCall(name, args, tools)
    if (!checked.ok) return checked
    const schema = tools.find(t => t?.function?.name === checked.name)?.function?.parameters
    const error = argumentError(checked.args, schema)
    return error ? { ok: false, error } : checked
  }
  const hasTools = tools.length > 0

  const pass = async (convId, text) => {
    const interceptor = new StreamInterceptor({
      allowedTools: allowedTools.size > 0 ? allowedTools : null,
      validate: hasTools ? validate : null,
      parseTools: hasTools,
      gateChars: 120,
      refusalPossible,
    })
    let session = convId
    let calls = 0
    let content = ""
    let thoughtAcc = ""
    const pending = []
    const apply = (out) => {
      if (requireTool) pending.push(out)
      if (out.thought) { thoughtAcc += out.thought; if (!requireTool) sink.thought(out.thought) }
      if (out.text) { content += out.text; if (!requireTool) sink.text(out.text) }
      if (out.toolCalls.length > 0) { calls += out.toolCalls.length; if (!requireTool) sink.calls(out.toolCalls) }
    }
    for await (const { text: chunk, sessionName } of client.sendStream(convId, text, {
      signal,
      modelId,
      bootstrapPrompt: fullPrompt,
      serverTools: hasTools && process.env.GE_DISABLE_SERVER_TOOLS === "1" ? false : undefined,
    })) {
      session = sessionName || session
      apply(interceptor.feedWithGate(chunk, isRefusalText))
    }
    apply(interceptor.finish())
    if (requireTool && calls > 0) {
      for (const out of pending) {
        if (out.thought) sink.thought(out.thought)
        if (out.text) sink.text(out.text)
        if (out.toolCalls.length) sink.calls(out.toolCalls)
      }
    }
    debugDump("pass", {
      promptChars: text.length,
      toolCount: tools.length,
      calls,
      rejectedCount: interceptor.rejected.length,
    })
    return { session, calls, content, rejected: interceptor.rejected }
  }

  const runPassWithRetry = async (convId, text) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await pass(convId, text)
      } catch (err) {
        if (attempt < maxRetries && isRetryableError(err) && !sink.started() &&
            !(err?.retryAfterMs > 60000)) {
          await sleep(Math.max(retryDelayMs * (attempt + 1), err?.retryAfterMs || 0), signal)
          continue
        }
        throw err
      }
    }
  }

  let session = conversationId
  const result = await runPassWithRetry(conversationId, prompt)
  session = result.session || session

  if (hasTools && result.calls === 0 && (requireTool || result.rejected.length > 0 || !result.content.trim())) {
    const second = await runPassWithRetry(session, repairPrompt(requireTool ? ["a tool call is required"] : result.rejected))
    session = second.session || session
    if (requireTool && second.calls === 0) {
      throw Object.assign(new Error("Required tool call was not returned"), { status: 502 })
    }
    if (second.calls === 0 && !second.content.trim()) {
      const reasons = [...result.rejected, ...second.rejected]
      sink.text(`${NO_CALL_ERROR}${reasons.length ? `: ${reasons.join("; ")}` : " (empty reply)"}. Set GE_DEBUG=1 for diagnostic counts]`)
    }
  }
  return session
}

async function generateWithExpiredSessionFallback(options) {
  try {
    return await generate(options)
  } catch (error) {
    if (!options.conversationId || ![400, 404].includes(error?.status) || options.sink.started()) {
      throw error
    }
    options.sessions.invalidate(options.sessionKey)
    return generate({
      ...options,
      conversationId: "",
      prompt: bootstrapPrompt(options.messages, options.tools),
    })
  }
}

function buildAssistantMessage(text, thought, calls) {
  /** @type {Record<string, any>} */
  const m = { role: "assistant", content: text || (calls.length > 0 ? null : "") }
  if (thought) m.reasoning_content = thought
  if (calls.length > 0) m.tool_calls = calls.map(({ index: _i, ...rest }) => rest)
  return m
}

async function handleNonStreaming({
  client, sessions, sessionKey, conversationId, prompt, fullPrompt, modelId, messages,
  allowedTools, tools, requireTool, completionId, created, signal, retryDelayMs, maxRetries,
}) {
  let text = ""
  let thought = ""
  const calls = []
  let session
  try {
    session = await generateWithExpiredSessionFallback({
      client, sessions, sessionKey, conversationId, prompt, fullPrompt, modelId, messages, tools, requireTool, allowedTools, signal, retryDelayMs, maxRetries,
      sink: {
        thought: (s) => { thought += s },
        text: (s) => { text += s },
        calls: (c) => { calls.push(...c) },
        started: () => Boolean(text || thought || calls.length),
      },
    })
  } catch (err) {
    return Response.json(
      { error: { message: String(err?.message || err), type: "upstream_error" } },
      { status: err?.status || 502 }
    )
  }

  const assistantMessage = buildAssistantMessage(text, thought, calls)
  if (session) {
    sessions.complete(sessionKey, {
      conversationId: session, model: modelId, requestMessages: messages, responseMessage: assistantMessage,
    })
  }
  const completionText = `${thought}${text}${calls.length ? JSON.stringify(calls) : ""}`
  return Response.json({
    id: completionId,
    object: "chat.completions",
    created,
    model: modelId,
    choices: [{ index: 0, message: assistantMessage, finish_reason: calls.length > 0 ? "tool_calls" : "stop" }],
    usage: buildUsage(messages, tools, completionText),
  })
}

function handleStreaming({
  client, sessions, queue, sessionKey, modelId, messages,
  allowedTools, tools, requireTool, completionId, created, signal, heartbeatMs, retryDelayMs, maxRetries,
}) {
  const encoder = new TextEncoder()
  const cancellation = new AbortController()
  const workSignal = AbortSignal.any([signal, cancellation.signal].filter(Boolean))
  let canceled = false
  const stream = new ReadableStream({
    cancel(reason) {
      canceled = true
      cancellation.abort(reason)
    },
    async start(controller) {
      const sendDelta = (delta, finishReason = null) => {
        controller.enqueue(encoder.encode(formatSseEvent({
          id: completionId, object: "chat.completion.chunk", created, model: modelId,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })))
      }
      let roleSent = false
      const ensureRole = () => {
        if (!roleSent) { roleSent = true; sendDelta({ role: "assistant" }) }
      }
      let text = ""
      let thought = ""
      const calls = []
      const heartbeat = heartbeatMs > 0
        ? setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": keepalive\n\n"))
            } catch {}
          }, heartbeatMs)
        : null
      try {
        await queue.run(sessionKey, async () => {
          workSignal.throwIfAborted()
          const prepared = sessions.prepare(sessionKey, messages, modelId)
          const fullPrompt = bootstrapPrompt(messages, tools)
          const prompt = prepared.isBootstrap
            ? fullPrompt
            : deltaPrompt(prepared.tailMessages, tools)
          let session
          try {
            session = await generateWithExpiredSessionFallback({
            client,
            sessions,
            sessionKey,
            conversationId: prepared.conversationId || "",
            prompt,
            fullPrompt,
            modelId,
            messages,
            tools,
            requireTool,
            allowedTools,
            signal: workSignal,
            retryDelayMs,
            maxRetries,
            sink: {
              thought: (s) => { ensureRole(); thought += s; sendDelta({ reasoning_content: s }) },
              text: (s) => { ensureRole(); text += s; sendDelta({ content: s }) },
              calls: (c) => { ensureRole(); calls.push(...c); sendDelta({ tool_calls: c }) },
              started: () => roleSent,
            },
            })
            workSignal.throwIfAborted()
          } catch (err) {
            if (!canceled && !workSignal.aborted) {
              sessions.invalidate(sessionKey)
            }
            throw err
          }
          ensureRole()
          sendDelta({}, calls.length > 0 ? "tool_calls" : "stop")
          const completionText = `${thought}${text}${calls.length ? JSON.stringify(calls) : ""}`
          controller.enqueue(encoder.encode(formatSseEvent({
            id: completionId,
            object: "chat.completion.chunk",
            created,
            model: modelId,
            choices: [],
            usage: buildUsage(messages, tools, completionText),
          })))
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          if (session) {
            sessions.complete(sessionKey, {
              conversationId: session, model: modelId, requestMessages: messages,
              responseMessage: buildAssistantMessage(text, thought, calls),
            })
          }
        }, workSignal)
      } catch (err) {
        if (canceled || workSignal.aborted) return
        controller.enqueue(encoder.encode(formatSseEvent({
          error: { message: String(err?.message || err), type: "upstream_error", status: err?.status || 502 },
        })))
        controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      } finally {
        if (heartbeat) clearInterval(heartbeat)
        if (!canceled) controller.close()
      }
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" },
  })
}
