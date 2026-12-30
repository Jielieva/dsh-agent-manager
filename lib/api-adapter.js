/**
 * OpenAI-compatible Chat Completions LLM adapter for Agent Manager.
 *
 * The adapter registers the `agent-manager-api` provider route with DSH's
 * `llm` service. Endpoint, API key, model, and capacities are read from the
 * plugin's stored API configuration at call time, so changing them in the
 * Agent Manager page reaches the next request without reloading the plugin.
 * Only Node built-ins are imported; the adapter is a plain object implementing
 * the same surface as DSH's LlmAdapter base class.
 */
import { API_PROVIDER } from './api-constants.js'

export { API_PROVIDER }

export const DEFAULT_API_CONFIG = {
  baseURL: '',
  apiKey: '',
  model: '',
  contextWindow: 128000,
  maxTokens: 8192,
}

const DSH_PRODUCT_VERSION = '0.2.2-rc.5'
const PRODUCT_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+(?:\/[!#$%&'*+.^_`|~0-9A-Za-z-]+)?$/

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

export function normalizeApiConfig(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    baseURL: typeof value.baseURL === 'string' ? value.baseURL.trim() : '',
    apiKey: typeof value.apiKey === 'string' ? value.apiKey.trim() : '',
    model: typeof value.model === 'string' ? value.model.trim() : '',
    contextWindow: boundedInt(value.contextWindow, DEFAULT_API_CONFIG.contextWindow, 1024, 4000000),
    maxTokens: boundedInt(value.maxTokens, DEFAULT_API_CONFIG.maxTokens, 1, 200000),
  }
}

export function isApiConfigured(raw) {
  const config = normalizeApiConfig(raw)
  return Boolean(config.baseURL && config.model)
}

function normalizeBaseURL(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw new Error('API base URL is empty')
  let url
  try {
    url = new URL(text)
  } catch {
    throw new Error('API base URL is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('API base URL must use http or https')
  }
  return text.replace(/\/+$/, '')
}

export function chatCompletionsUrl(baseURL) {
  const base = normalizeBaseURL(baseURL)
  if (/\/chat\/completions$/i.test(base)) return base
  return `${base}/chat/completions`
}

export function modelsUrl(baseURL) {
  let base = normalizeBaseURL(baseURL)
  base = base.replace(/\/chat\/completions$/i, '')
  if (/\/models$/i.test(base)) return base
  return `${base}/models`
}

export function attributionHeaders() {
  let userAgent = `deepseek-harness/${DSH_PRODUCT_VERSION} (+https://github.com/deepseek-ai/deepseek-harness)`
  const suffix = process.env.DSH_USER_AGENT_SUFFIX
  if (typeof suffix === 'string' && suffix && PRODUCT_TOKEN.test(suffix)) {
    userAgent += ` ${suffix}`
  }
  return { 'user-agent': userAgent }
}

export function apiHeaders(apiKey, accept = 'text/event-stream, application/json') {
  const headers = {
    'content-type': 'application/json',
    accept,
    ...attributionHeaders(),
  }
  if (typeof apiKey === 'string' && apiKey) headers.authorization = `Bearer ${apiKey}`
  return headers
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * Convert DSH request messages into Chat Completions messages.
 * @param {readonly any[]} messages
 * @param {string | undefined} system
 */
export function buildOpenAIMessages(messages, system) {
  const out = []
  const list = Array.isArray(messages) ? messages : []
  if (typeof system === 'string' && system.trim() && !list.some(message => message && message.role === 'system')) {
    out.push({ role: 'system', content: system })
  }
  for (const message of list) {
    if (!message || typeof message !== 'object') continue
    const role = message.role
    const content = message.content
    if (role === 'system' || role === 'developer') {
      const text = textOfContent(content)
      if (text) out.push({ role: 'system', content: text })
      continue
    }
    if (role === 'user') {
      const text = textOfContent(content)
      if (text) out.push({ role: 'user', content: text })
      continue
    }
    if (role === 'assistant') {
      const blocks = Array.isArray(content) ? content : []
      const textParts = []
      const toolCalls = []
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string') textParts.push(block.text)
        else if (block.type === 'tool-call' && typeof block.name === 'string') {
          toolCalls.push({
            id: typeof block.id === 'string' && block.id ? block.id : `call_${toolCalls.length}`,
            type: 'function',
            function: {
              name: block.name,
              arguments: typeof block.arguments === 'string'
                ? block.arguments
                : JSON.stringify(block.arguments ?? {}),
            },
          })
        }
      }
      const text = textParts.join('\n')
      if (!text && toolCalls.length === 0) continue
      const outMessage = { role: 'assistant', content: text || '' }
      if (toolCalls.length > 0) outMessage.tool_calls = toolCalls
      out.push(outMessage)
      continue
    }
    if (role === 'tool') {
      const text = textOfContent(content)
      const callId = message.toolCallId || message.tool_call_id || message.callId
      if (callId) out.push({ role: 'tool', tool_call_id: String(callId), content: text || '' })
    }
  }
  return out
}

/**
 * @param {any} options GenerateOptions-shaped request.
 * @param {any} rawConfig
 */
export function buildRequestBody(options, rawConfig) {
  const config = normalizeApiConfig(rawConfig)
  const model = typeof options?.model === 'string' && options.model.trim()
    ? options.model.trim()
    : config.model
  if (!model) throw new Error('API model is empty')
  const body = {
    model,
    messages: buildOpenAIMessages(options?.messages, options?.system),
    stream: true,
    stream_options: { include_usage: true },
  }
  const tools = Array.isArray(options?.tools)
    ? options.tools.filter(tool => tool && typeof tool.name === 'string')
    : []
  if (tools.length > 0) {
    body.tools = tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : '',
        parameters: tool.parameters && typeof tool.parameters === 'object'
          ? tool.parameters
          : { type: 'object', properties: {} },
      },
    }))
    body.tool_choice = 'auto'
  }
  if (Number.isFinite(options?.temperature)) body.temperature = options.temperature
  const maxTokens = Number.isFinite(options?.maxTokens) ? options.maxTokens : config.maxTokens
  if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.trunc(maxTokens)
  if (Array.isArray(options?.stop) && options.stop.length > 0) body.stop = options.stop
  return body
}

function mapUsage(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!Number.isFinite(raw.prompt_tokens) && !Number.isFinite(raw.completion_tokens) && !Number.isFinite(raw.total_tokens)) {
    return null
  }
  const promptTokens = Number.isFinite(raw.prompt_tokens) ? Math.max(0, Math.trunc(raw.prompt_tokens)) : 0
  const completionTokens = Number.isFinite(raw.completion_tokens) ? Math.max(0, Math.trunc(raw.completion_tokens)) : 0
  const cachedRaw = raw.prompt_tokens_details && typeof raw.prompt_tokens_details === 'object'
    ? raw.prompt_tokens_details.cached_tokens
    : raw.prompt_cache_hit_tokens
  const cached = Number.isFinite(cachedRaw) && cachedRaw > 0 ? Math.min(promptTokens, Math.trunc(cachedRaw)) : 0
  const usage = {
    inputTokens: Math.max(0, promptTokens - cached),
    outputTokens: completionTokens,
  }
  const total = Number.isFinite(raw.total_tokens)
    ? Math.trunc(raw.total_tokens)
    : promptTokens + completionTokens
  if (Number.isFinite(total)) usage.totalTokens = Math.max(0, total)
  if (cached > 0) usage.cacheReadTokens = cached
  const reasoningRaw = raw.completion_tokens_details && typeof raw.completion_tokens_details === 'object'
    ? raw.completion_tokens_details.reasoning_tokens
    : undefined
  if (Number.isFinite(reasoningRaw) && reasoningRaw > 0) usage.reasoningTokens = Math.trunc(reasoningRaw)
  return usage
}

function finishReasonFor(rawReason, hasToolCalls) {
  if (hasToolCalls) return { kind: 'tool-calls' }
  const reason = typeof rawReason === 'string' ? rawReason.toLowerCase() : ''
  if (reason === 'length' || reason === 'max_tokens') return { kind: 'max-tokens' }
  if (reason === 'tool_calls' || reason === 'function_call') return { kind: 'tool-calls' }
  return { kind: 'stop' }
}

function finishError(message, code, status) {
  return {
    type: 'finish',
    reason: {
      kind: 'error',
      failure: {
        message: String(message || 'API request failed'),
        code: String(code || 'API_ERROR'),
        ...(Number.isFinite(status) ? { status } : {}),
      },
    },
  }
}

async function readErrorFailure(response) {
  let text = ''
  try { text = await response.text() } catch {}
  let message = text
  try {
    const data = JSON.parse(text)
    message = data?.error?.message || data?.message || (typeof data?.error === 'string' ? data.error : text)
  } catch {}
  message = String(message || response.statusText || 'request failed').trim().slice(0, 800)
  return {
    message: `API endpoint returned HTTP ${response.status}: ${message}`,
    code: `HTTP_${response.status}`,
    status: response.status,
  }
}

function createStreamState() {
  return {
    blocks: new Map(),
    nextIndex: 0,
    usage: null,
    finishReason: '',
  }
}

function ensureBlock(state, key, blockType) {
  let block = state.blocks.get(key)
  if (block) return { block, started: false }
  block = {
    index: state.nextIndex++,
    key,
    type: blockType,
    text: '',
    id: '',
    name: '',
    arguments: '',
  }
  state.blocks.set(key, block)
  return { block, started: true }
}

/** @param {Record<string, any>} data */
function* handleStreamData(data, state) {
  if (data && data.error) {
    const message = typeof data.error === 'object'
      ? (data.error.message || JSON.stringify(data.error))
      : String(data.error)
    throw new Error(`API error: ${message}`)
  }
  if (data && data.usage) {
    const mapped = mapUsage(data.usage)
    if (mapped) state.usage = mapped
  }
  const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined
  if (!choice) return
  if (typeof choice.finish_reason === 'string' && choice.finish_reason) state.finishReason = choice.finish_reason
  const delta = choice.delta && typeof choice.delta === 'object'
    ? choice.delta
    : (choice.message && typeof choice.message === 'object' ? choice.message : {})
  const reasoningDelta = typeof delta.reasoning_content === 'string'
    ? delta.reasoning_content
    : typeof delta.reasoning === 'string'
      ? delta.reasoning
      : ''
  if (reasoningDelta) {
    const { block, started } = ensureBlock(state, 'reasoning', 'reasoning')
    if (started) yield { type: 'block-start', index: block.index, blockType: 'reasoning' }
    block.text += reasoningDelta
    yield { type: 'reasoning-delta', index: block.index, text: reasoningDelta }
  }
  if (typeof delta.content === 'string' && delta.content.length > 0) {
    const { block, started } = ensureBlock(state, 'text', 'text')
    if (started) yield { type: 'block-start', index: block.index, blockType: 'text' }
    block.text += delta.content
    yield { type: 'text-delta', index: block.index, text: delta.content }
  }
  if (Array.isArray(delta.tool_calls)) {
    for (const call of delta.tool_calls) {
      if (!call || typeof call !== 'object') continue
      const toolIndex = Number.isInteger(call.index) && call.index >= 0 ? call.index : 0
      const key = `tool:${toolIndex}`
      const { block, started } = ensureBlock(state, key, 'tool-call')
      if (started) yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
      const incomingId = typeof call.id === 'string' && call.id ? call.id : ''
      if (!block.id) block.id = incomingId || `call_${block.index}`
      const incomingName = call.function && typeof call.function.name === 'string' ? call.function.name : ''
      if (incomingName) block.name = incomingName
      const argsDelta = call.function && typeof call.function.arguments === 'string'
        ? call.function.arguments
        : ''
      block.arguments += argsDelta
      yield {
        type: 'tool-call-delta',
        index: block.index,
        id: block.id,
        ...(incomingName ? { name: incomingName } : {}),
        argumentsDelta: argsDelta,
      }
    }
  }
}

function* finalizeStream(state) {
  const ordered = [...state.blocks.values()].sort((a, b) => a.index - b.index)
  for (const block of ordered) {
    if (block.type === 'reasoning') {
      yield { type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } }
    } else if (block.type === 'text') {
      yield { type: 'block-end', index: block.index, block: { type: 'text', text: block.text } }
    } else {
      yield {
        type: 'block-end', index: block.index,
        block: {
          type: 'tool-call',
          id: block.id || `call_${block.index}`,
          name: block.name || 'unknown',
          arguments: block.arguments,
        },
      }
    }
  }
  if (state.usage) yield { type: 'usage', usage: state.usage }
  const hasToolCalls = ordered.some(block => block.type === 'tool-call')
  yield { type: 'finish', reason: finishReasonFor(state.finishReason, hasToolCalls) }
}

async function* readStreamingResponse(response) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    yield* emitJsonText(text)
    return
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const state = createStreamState()
  let buffer = ''
  let done = false
  try {
    while (!done) {
      const read = await reader.read()
      if (read.done) {
        done = true
        buffer += decoder.decode()
      } else {
        buffer += decoder.decode(read.value, { stream: true })
      }
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (!payload) continue
        if (payload === '[DONE]') {
          done = true
          buffer = ''
          break
        }
        let data
        try {
          data = JSON.parse(payload)
        } catch {
          throw new Error('API returned malformed SSE data')
        }
        yield* handleStreamData(data, state)
      }
    }
    if (buffer.trim()) {
      const trimmed = buffer.trim()
      if (trimmed.startsWith('data:')) {
        const payload = trimmed.slice(5).trim()
        if (payload && payload !== '[DONE]') {
          let data
          try { data = JSON.parse(payload) } catch { throw new Error('API returned malformed SSE data') }
          yield* handleStreamData(data, state)
        }
      }
    }
    yield* finalizeStream(state)
  } finally {
    try { reader.releaseLock() } catch {}
  }
}

function* emitJsonText(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    yield finishError('API returned an invalid JSON response', 'API_INVALID_RESPONSE')
    return
  }
  if (data && data.error) {
    const message = typeof data.error === 'object'
      ? (data.error.message || JSON.stringify(data.error))
      : String(data.error)
    yield finishError(message, 'API_ERROR')
    return
  }
  const choice = Array.isArray(data?.choices) ? data.choices[0] : undefined
  if (!choice) {
    yield finishError('API response contains no choices', 'API_INVALID_RESPONSE')
    return
  }
  const message = choice.message && typeof choice.message === 'object' ? choice.message : {}
  let index = 0
  const reasoning = typeof message.reasoning_content === 'string'
    ? message.reasoning_content
    : typeof message.reasoning === 'string' ? message.reasoning : ''
  if (reasoning) {
    yield { type: 'block-start', index, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index, text: reasoning }
    yield { type: 'block-end', index, block: { type: 'reasoning', text: reasoning } }
    index++
  }
  const content = typeof message.content === 'string'
    ? message.content
    : textOfContent(message.content)
  if (content) {
    yield { type: 'block-start', index, blockType: 'text' }
    yield { type: 'text-delta', index, text: content }
    yield { type: 'block-end', index, block: { type: 'text', text: content } }
    index++
  }
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const call of calls) {
    if (!call || typeof call !== 'object') continue
    const id = typeof call.id === 'string' && call.id ? call.id : `call_${index}`
    const name = call.function && typeof call.function.name === 'string' ? call.function.name : ''
    const args = call.function && typeof call.function.arguments === 'string'
      ? call.function.arguments
      : JSON.stringify(call.function?.arguments ?? {})
    yield { type: 'block-start', index, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index, id, ...(name ? { name } : {}), argumentsDelta: args }
    yield { type: 'block-end', index, block: { type: 'tool-call', id, name: name || 'unknown', arguments: args } }
    index++
  }
  const usage = mapUsage(data.usage)
  if (usage) yield { type: 'usage', usage }
  yield { type: 'finish', reason: finishReasonFor(choice.finish_reason, calls.length > 0) }
}

/**
 * List models exposed by an OpenAI-compatible endpoint (GET /models).
 * @param {any} rawConfig
 * @param {AbortSignal | undefined} signal
 */
export async function listApiModels(rawConfig, signal) {
  const config = normalizeApiConfig(rawConfig)
  if (!config.baseURL) throw new Error('API base URL is empty')
  const url = modelsUrl(config.baseURL)
  let response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: apiHeaders(config.apiKey, 'application/json'),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`Could not reach API endpoint: ${error?.message ?? String(error)}`)
  }
  if (!response.ok) {
    const failure = await readErrorFailure(response)
    throw new Error(failure.message)
  }
  const data = await response.json().catch(() => null)
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
        ? data.models
        : []
  const models = []
  const seen = new Set()
  for (const item of list) {
    const id = typeof item === 'string' ? item : item?.id ?? item?.name
    if (typeof id !== 'string' || !id.trim() || seen.has(id.trim())) continue
    const normalized = id.trim()
    seen.add(normalized)
    models.push({
      id: normalized,
      name: typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : normalized,
    })
    if (models.length >= 200) break
  }
  return models
}

/**
 * Create the plain-object adapter registered as the `agent-manager-api` provider.
 * @param {{ getConfig: () => any, log?: (level: string, message: string) => void }} options
 */
export function createApiAdapter(options) {
  const getConfig = typeof options?.getConfig === 'function' ? options.getConfig : () => ({})
  const describe = typeof options?.describe === 'function' ? options.describe : () => undefined
  const log = typeof options?.log === 'function' ? options.log : () => {}
  const requestTimeoutMs = Number.isFinite(options?.timeoutMs) ? Math.max(1000, Math.trunc(options.timeoutMs)) : 60000
  const maxRetries = Number.isFinite(options?.maxRetries) ? Math.max(0, Math.trunc(options.maxRetries)) : 3
  const retryBaseDelayMs = Number.isFinite(options?.baseDelayMs) ? Math.max(50, Math.trunc(options.baseDelayMs)) : 500

  function sleep(ms, signal) {
    return new Promise(resolve => {
      const timer = setTimeout(done, ms)
      function done() {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', done)
        resolve()
      }
      if (signal) signal.addEventListener('abort', done, { once: true })
    })
  }

  /**
   * Fetch with a per-attempt header timeout and exponential backoff + jitter
   * retries for network errors, HTTP 429, and HTTP 5xx. The timeout covers the
   * connect/headers phase only so long streaming generations are not cut off.
   */
  async function fetchWithRetries(url, init, outerSignal) {
    let lastResponse = null
    let lastError = null
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (outerSignal?.aborted) {
        const error = new Error('API request aborted')
        error.name = 'AbortError'
        throw error
      }
      const headerController = new AbortController()
      const timer = setTimeout(() => {
        try { headerController.abort(new Error('API request timed out')) } catch {}
      }, requestTimeoutMs)
      const attemptSignal = outerSignal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([outerSignal, headerController.signal])
        : (outerSignal || headerController.signal)
      try {
        const response = await fetch(url, { ...init, signal: attemptSignal })
        clearTimeout(timer)
        lastResponse = response
        const retryable = !response.ok && (response.status === 429 || response.status >= 500)
        if (!retryable || attempt >= maxRetries) return response
        try { await response.body?.cancel?.() } catch {}
        log('warn', `agent-manager: API HTTP ${response.status}; retrying (${attempt + 1}/${maxRetries})`)
        lastError = new Error(`API HTTP ${response.status}`)
      } catch (error) {
        clearTimeout(timer)
        if (outerSignal?.aborted) throw error
        lastError = error
        if (attempt >= maxRetries) throw error
        log('warn', `agent-manager: API request failed (${error?.message ?? String(error)}); retrying (${attempt + 1}/${maxRetries})`)
      }
      const backoff = Math.min(10000, retryBaseDelayMs * (2 ** attempt)) + Math.floor(Math.random() * retryBaseDelayMs)
      await sleep(backoff, outerSignal)
    }
    if (lastResponse) return lastResponse
    throw lastError || new Error('API request failed')
  }

  function configFor(provider) {
    try {
      return normalizeApiConfig(getConfig(provider))
    } catch {
      return normalizeApiConfig(undefined)
    }
  }

  function resolveModelInfo(provider, model) {
    const config = configFor(provider)
    const id = typeof model === 'string' ? model.trim() : ''
    if (!id) throw new Error('API model is empty')
    if (!config.baseURL) {
      throw new Error('Agent Manager API is not configured: set the base URL and model in the Agent Manager page')
    }
    return {
      provider,
      id,
      name: id,
      inputModalities: ['text'],
      context: { contextWindow: config.contextWindow },
      defaultMaxTokens: config.maxTokens,
    }
  }

  async function* generate(requestOptions, config) {
    const normalized = normalizeApiConfig(config)
    const model = typeof requestOptions?.model === 'string' && requestOptions.model.trim()
      ? requestOptions.model.trim()
      : normalized.model
    if (!normalized.baseURL || !model) {
      yield finishError(
        'Agent Manager API is not configured: set the API base URL and model in the Agent Manager page.',
        'API_NOT_CONFIGURED',
      )
      return
    }
    let url
    let body
    try {
      url = chatCompletionsUrl(normalized.baseURL)
      body = buildRequestBody({ ...requestOptions, model }, normalized)
    } catch (error) {
      yield finishError(error?.message ?? String(error), 'API_REQUEST_INVALID')
      return
    }
    if (typeof requestOptions?.purpose === 'string') {
      log('info', `agent-manager: API request (${requestOptions.purpose}) model=${model}`)
    }
    let response
    try {
      response = await fetchWithRetries(url, {
        method: 'POST',
        headers: apiHeaders(normalized.apiKey),
        body: JSON.stringify(body),
      }, requestOptions?.signal)
    } catch (error) {
      if (requestOptions?.signal?.aborted) throw error
      yield finishError(`Could not reach API endpoint: ${error?.message ?? String(error)}`, 'API_NETWORK_ERROR')
      return
    }
    if (!response.ok) {
      const failure = await readErrorFailure(response)
      yield { type: 'finish', reason: { kind: 'error', failure } }
      return
    }
    const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase()
    try {
      if (response.body && !contentType.includes('application/json')) {
        yield* readStreamingResponse(response)
      } else {
        const text = await response.text()
        yield* emitJsonText(text)
      }
    } catch (error) {
      if (requestOptions?.signal?.aborted) throw error
      yield finishError(`API stream failed: ${error?.message ?? String(error)}`, 'API_STREAM_ERROR')
    }
  }

  return {
    providerInfo(provider) {
      const info = describe(provider)
      const name = info && typeof info.name === 'string' && info.name
        ? info.name
        : 'Agent Manager API'
      return { id: provider, name }
    },
    providerRetryPolicy() {
      return undefined
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(_provider, _model, image) {
      return {
        width: Number.isFinite(image?.width) ? image.width : 0,
        height: Number.isFinite(image?.height) ? image.height : 0,
        maxBytes: Number.isFinite(image?.bytes) ? image.bytes : 0,
      }
    },
    async listModels(provider) {
      const config = configFor(provider)
      if (!config.baseURL || !config.model) return []
      return [{
        provider,
        id: config.model,
        name: config.model,
        inputModalities: ['text'],
      }]
    },
    async resolveModel(provider, model) {
      return resolveModelInfo(provider, model)
    },
    async prepareCall(provider, model) {
      const config = configFor(provider)
      const info = resolveModelInfo(provider, model)
      return {
        model: info,
        stream: requestOptions => generate(requestOptions, config),
      }
    },
    stream(requestOptions) {
      return generate(requestOptions, configFor(requestOptions?.provider))
    },
  }
}

export const API_ADAPTER_TEST = {
  buildOpenAIMessages,
  buildRequestBody,
  mapUsage,
  finishReasonFor,
  attributionHeaders,
  readErrorFailure,
}
