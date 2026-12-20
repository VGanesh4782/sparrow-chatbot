import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const maxBodyBytes = 200_000
const systemPrompt = 'You are Sparrow, a helpful, thoughtful, and friendly assistant. Be clear and conversational.'
const defaultGeminiModel = 'gemini-3.5-flash-lite'
const defaultMagnitudeBaseUrl = 'http://127.0.0.1:10100/inference/v1'
const magnitudeProbeTimeoutMs = 2_500
const magnitudeChatTimeoutMs = 240_000
const magnitudeMaxTokens = 4_096
const magnitudeTitleMaxTokens = 2_048
const geminiChatTimeoutMs = 60_000
const geminiMaxTokens = 2_048
const geminiTitleMaxTokens = 256
const maxTitleLength = 44
const titleSystemPrompt = [
  'You write short, unique topic titles for a chat sidebar.',
  'Summarize the topic in 2 to 5 words (under 40 characters) as a noun phrase.',
  'Never echo or copy the user’s question verbatim.',
  'Examples:',
  '- "hello" -> Friendly Check-In',
  '- "what are you?" -> Sparrow Capabilities Overview',
  '- "what is a LLM" -> Large Language Model Basics',
  '- "Explain how the internet works" -> How the Internet Works',
  'Return ONLY the plain title text: no quotes, no markdown, no prefixes like "Title:", and no trailing punctuation.',
  'Your title must be distinct from every existing title listed by the user.',
].join('\n')

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

function parseEnvValue(rawValue) {
  const raw = rawValue.trim()
  if (raw.startsWith('"') || raw.startsWith("'")) {
    const quote = raw[0]
    let out = ''
    for (let i = 1; i < raw.length; i += 1) {
      const ch = raw[i]
      if (quote === '"' && ch === '\\' && i + 1 < raw.length) {
        out += raw[i + 1]
        i += 1
        continue
      }
      if (ch === quote) return out
      out += ch
    }
    return raw.slice(1)
  }
  return raw.replace(/\s+#.*$/, '').trim()
}

const envPath = path.join(root, '.env')
if (existsSync(envPath)) {
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match || process.env[match[1]] !== undefined) continue
    process.env[match[1]] = parseEnvValue(match[2])
  }
}

const port = Number(process.env.PORT) || 3001
const host = process.env.HOST?.trim() || '0.0.0.0'
const geminiModel = process.env.GEMINI_MODEL?.trim() || defaultGeminiModel
const magnitudeBaseUrl = (process.env.MAGNITUDE_BASE_URL?.trim() || defaultMagnitudeBaseUrl).replace(/\/+$/, '')
const configuredMagnitudeModel = process.env.MAGNITUDE_MODEL?.trim() || ''
const configuredDefaultProvider = (process.env.DEFAULT_PROVIDER?.trim() || '').toLowerCase()
const rateLimitWindowMs = 60_000
const configuredRateLimit = Number.parseInt(process.env.RATE_LIMIT_PER_MIN || '', 10)
const chatRateLimitPerMin = Number.isFinite(configuredRateLimit) && configuredRateLimit > 0 ? configuredRateLimit : 30
const titleRateLimitPerMin = Number.isFinite(configuredRateLimit) && configuredRateLimit > 0 ? Math.max(configuredRateLimit, configuredRateLimit * 2) : 60
const rateBuckets = new Map()

function normalizeOrigin(value) {
  const trimmed = String(value || '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.origin
  } catch {
    return ''
  }
}

const allowedOrigins = new Set(['http://localhost:5173', 'http://127.0.0.1:5173'])
for (const entry of (process.env.ALLOWED_ORIGIN || '').split(',')) {
  const normalized = normalizeOrigin(entry)
  if (normalized) allowedOrigins.add(normalized)
}

function applyCors(request, response) {
  response.setHeader('Vary', 'Origin')
  const originHeader = request.headers.origin
  if (!originHeader) return { allowed: true, matched: false }
  const requestOrigin = normalizeOrigin(originHeader)
  if (requestOrigin && allowedOrigins.has(requestOrigin)) {
    response.setHeader('Access-Control-Allow-Origin', requestOrigin)
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    return { allowed: true, matched: true }
  }
  return { allowed: false, matched: false }
}

function getClientIp(request) {
  const forwarded = request.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim()
  }
  return request.socket?.remoteAddress || 'unknown'
}

function checkRateLimit(request, response, bucketName, limitPerMin) {
  const now = Date.now()
  if (rateBuckets.size > 500) {
    for (const [key, entry] of rateBuckets) {
      if (entry.resetAt <= now) rateBuckets.delete(key)
    }
  }
  const key = `${bucketName}:${getClientIp(request)}`
  const existing = rateBuckets.get(key)
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + rateLimitWindowMs })
    return true
  }
  if (existing.count >= limitPerMin) {
    const retryAfter = Math.max(1, Math.ceil((existing.resetAt - now) / 1000))
    response.setHeader('Retry-After', String(retryAfter))
    respond(response, 429, { error: 'Too many requests. Please wait a moment and try again.' })
    return false
  }
  existing.count += 1
  return true
}

function handleHealth(request, response) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD, OPTIONS')
    return respond(response, 405, { error: 'Method not allowed.' })
  }
  if (request.method === 'HEAD') {
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    return response.end()
  }
  return respond(response, 200, { ok: true })
}

function getGeminiApiKey() {
  return process.env.GEMINI_API_KEY?.trim() || ''
}

function getMagnitudeHealthUrl() {
  if (/\/inference\/v1$/i.test(magnitudeBaseUrl)) {
    return `${magnitudeBaseUrl.replace(/\/inference\/v1$/i, '')}/health`
  }
  try {
    return new URL('/health', magnitudeBaseUrl).toString()
  } catch {
    return `${magnitudeBaseUrl}/health`
  }
}

function respond(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(JSON.stringify(data))
}

async function readJson(request) {
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBodyBytes) {
      const error = new Error('The request is too large.')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const error = new Error('Send a valid JSON request.')
    error.status = 400
    throw error
  }
}

async function readUpstreamJson(upstream) {
  const raw = await upstream.text()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function extractOpenAIContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('')
  }
  return ''
}

function stripThinkingBlocks(text) {
  let cleaned = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
  const openIndex = cleaned.search(/<think\b[^>]*>/i)
  if (openIndex !== -1) {
    cleaned = cleaned.slice(0, openIndex)
  }
  return cleaned.trim()
}

async function probeMagnitude() {
  const modelsUrl = `${magnitudeBaseUrl}/models`
  const healthUrl = getMagnitudeHealthUrl()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), magnitudeProbeTimeoutMs)

  try {
    const upstream = await fetch(modelsUrl, { signal: controller.signal })
    if (!upstream.ok) {
      return {
        status: 'no-model',
        baseUrl: magnitudeBaseUrl,
        model: null,
        configuredModel: configuredMagnitudeModel || null,
        availableModels: [],
        modelMismatch: false,
        message: 'Magnitude responded, but no finished model IDs are available yet. Finish downloading or loading a model in Magnitude and try again.',
      }
    }

    const result = await readUpstreamJson(upstream)
    const availableModels = Array.isArray(result?.data)
      ? result.data
          .map((entry) => (typeof entry?.id === 'string' ? entry.id.trim() : ''))
          .filter(Boolean)
      : []

    if (availableModels.length === 0) {
      return {
        status: 'no-model',
        baseUrl: magnitudeBaseUrl,
        model: null,
        configuredModel: configuredMagnitudeModel || null,
        availableModels: [],
        modelMismatch: false,
        message: 'Magnitude is running, but no finished model IDs are available yet. Finish downloading or loading a model in Magnitude and try again.',
      }
    }

    if (configuredMagnitudeModel) {
      if (!availableModels.includes(configuredMagnitudeModel)) {
        return {
          status: 'no-model',
          baseUrl: magnitudeBaseUrl,
          model: null,
          configuredModel: configuredMagnitudeModel,
          availableModels,
          modelMismatch: true,
          message: `MAGNITUDE_MODEL "${configuredMagnitudeModel}" does not match any available model ID from Magnitude (available: ${availableModels.join(', ')}). Use an exact model ID (not a display name) or leave MAGNITUDE_MODEL empty to auto-detect.`,
        }
      }
      return {
        status: 'ready',
        baseUrl: magnitudeBaseUrl,
        model: configuredMagnitudeModel,
        configuredModel: configuredMagnitudeModel,
        availableModels,
        modelMismatch: false,
        message: '',
      }
    }

    return {
      status: 'ready',
      baseUrl: magnitudeBaseUrl,
      model: availableModels[0],
      configuredModel: null,
      availableModels,
      modelMismatch: false,
      message: '',
    }
  } catch (error) {
    if (error.name !== 'AbortError') {
      try {
        await fetch(healthUrl, { signal: controller.signal })
        return {
          status: 'no-model',
          baseUrl: magnitudeBaseUrl,
          model: null,
          configuredModel: configuredMagnitudeModel || null,
          availableModels: [],
          modelMismatch: false,
          message: 'Magnitude is running, but no finished model IDs are available yet. Finish downloading or loading a model in Magnitude and try again.',
        }
      } catch {
        // Fall through to offline status below.
      }
    }
    return {
      status: 'offline',
      baseUrl: magnitudeBaseUrl,
      model: null,
      configuredModel: configuredMagnitudeModel || null,
      availableModels: [],
      modelMismatch: false,
      message: `Magnitude is offline or unreachable at ${magnitudeBaseUrl}. Start Magnitude and try again.`,
    }
  } finally {
    clearTimeout(timeout)
  }
}

function getGeminiStatus() {
  const configured = Boolean(getGeminiApiKey())
  return {
    configured,
    status: configured ? 'ready' : 'unconfigured',
    model: geminiModel,
    message: configured
      ? ''
      : 'Gemini is not configured yet. Add GEMINI_API_KEY to your .env file and restart the app.',
  }
}

function resolveDefaultProvider(magnitudeStatus, geminiStatus) {
  if (configuredDefaultProvider === 'magnitude' || configuredDefaultProvider === 'gemini') {
    return configuredDefaultProvider
  }
  if (magnitudeStatus.status === 'ready') return 'magnitude'
  if (geminiStatus.configured) return 'gemini'
  return 'magnitude'
}

async function handleProviders(request, response) {
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET')
    return respond(response, 405, { error: 'Use GET to check providers.' })
  }

  const [magnitude, gemini] = await Promise.all([
    probeMagnitude(),
    Promise.resolve(getGeminiStatus()),
  ])
  const defaultProvider = resolveDefaultProvider(magnitude, gemini)

  return respond(response, 200, {
    defaultProvider,
    configuredDefaultProvider:
      configuredDefaultProvider === 'magnitude' || configuredDefaultProvider === 'gemini'
        ? configuredDefaultProvider
        : null,
    providers: {
      magnitude,
      gemini,
    },
  })
}

async function callGemini(messages, response) {
  const apiKey = getGeminiApiKey()
  if (!apiKey) {
    return respond(response, 503, {
      error: 'Gemini is not configured yet. Add GEMINI_API_KEY to the .env file and restart the app.',
    })
  }

  if (messages[messages.length - 1].role !== 'user') {
    return respond(response, 400, { error: 'The conversation must end with your message.' })
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), geminiChatTimeoutMs)
  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: messages.map(({ role, text }) => ({ role, parts: [{ text }] })),
          generationConfig: { maxOutputTokens: geminiMaxTokens },
        }),
      },
    )
    const result = await readUpstreamJson(upstream)

    if (!upstream.ok) {
      const providerMessage = result?.error?.message
      if (upstream.status === 401 || upstream.status === 403) {
        return respond(response, 502, { error: 'Gemini rejected the API key. Check that it is valid and enabled in Google AI Studio.' })
      }
      if (upstream.status === 429) {
        return respond(response, 429, { error: 'Gemini is busy or its quota has been reached. Wait a little and try again.' })
      }
      return respond(response, 502, {
        error: typeof providerMessage === 'string' ? `Gemini error: ${providerMessage}` : 'Gemini could not answer. Please try again.',
      })
    }

    const reply = result?.candidates?.[0]?.content?.parts
      ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim()

    if (!reply) {
      return respond(response, 502, { error: 'Gemini returned an empty reply. Please try asking another way.' })
    }
    return respond(response, 200, { reply, provider: 'gemini', model: geminiModel })
  } catch (error) {
    if (error.name === 'AbortError') {
      return respond(response, 504, { error: 'Gemini took too long to respond. Please try again.' })
    }
    console.error('Gemini request failed:', error.message)
    return respond(response, 502, { error: 'Could not reach Gemini. Check your internet connection and try again.' })
  } finally {
    clearTimeout(timeout)
  }
}

async function callMagnitude(messages, response, preprobedStatus = null) {
  let activeModel = configuredMagnitudeModel
  if (!activeModel) {
    const status = preprobedStatus ?? await probeMagnitude()
    if (status.status !== 'ready' || !status.model) {
      return respond(response, 503, { error: status.message })
    }
    activeModel = status.model
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), magnitudeChatTimeoutMs)

  try {
    const upstream = await fetch(`${magnitudeBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: activeModel,
        messages: [
          { role: 'system', content: systemPrompt },
          ...messages.map(({ role, text }) => ({
            role: role === 'model' ? 'assistant' : 'user',
            content: text,
          })),
        ],
        max_tokens: magnitudeMaxTokens,
      }),
    })
    const result = await readUpstreamJson(upstream)

    if (!upstream.ok) {
      const providerMessage = result?.error?.message || result?.message
      return respond(response, 502, {
        error: typeof providerMessage === 'string' && providerMessage.trim()
          ? `Magnitude error: ${providerMessage.trim()}`
          : 'Magnitude could not answer. Make sure a model is loaded and try again.',
      })
    }

    const choice = result?.choices?.[0]
    const rawContent = extractOpenAIContent(choice?.message?.content)
    const reply = stripThinkingBlocks(rawContent)

    if (!reply) {
      if (choice?.finish_reason === 'length') {
        return respond(response, 502, {
          error: `Magnitude ran out of token budget (${magnitudeMaxTokens} tokens) before replying. Try a shorter prompt or a model with less reasoning overhead.`,
        })
      }
      return respond(response, 502, { error: 'Magnitude returned an empty reply. Please try asking another way.' })
    }

    return respond(response, 200, { reply, provider: 'magnitude', model: activeModel })
  } catch (error) {
    if (error.name === 'AbortError') {
      return respond(response, 504, {
        error: 'Magnitude took too long to respond (timed out after 4 minutes). Check that the model is loaded and try again.',
      })
    }
    console.error('Magnitude request failed:', error.message)
    return respond(response, 503, {
      error: `Could not reach Magnitude at ${magnitudeBaseUrl}. Make sure Magnitude is running and try again.`,
    })
  } finally {
    clearTimeout(timeout)
  }
}

function sanitizeTitle(rawText) {
  let text = stripThinkingBlocks(String(rawText || ''))
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ''
  text = firstLine
    .replace(/^(?:title|topic|summary|chat\s+title)\s*:\s*/i, '')
    .replace(/^[-•*#\s]+/, '')
    .replace(/[*_`~]+/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?:;,\-–—]+$/g, '')
    .trim()

  if (!text) return ''

  if (text.length > maxTitleLength) {
    const sliced = text.slice(0, maxTitleLength + 1)
    const lastSpace = sliced.lastIndexOf(' ')
    text = (lastSpace >= 8 ? sliced.slice(0, lastSpace) : text.slice(0, maxTitleLength)).trim()
    text = text.replace(/[.!?:;,\-–—]+$/g, '').trim()
  }

  return text
}

function selectTitleMessages(messages) {
  const windowed = messages.length <= 8 ? messages : [...messages.slice(0, 4), ...messages.slice(-4)]
  return windowed.map((message) => ({
    role: message.role,
    text: message.text.length > 600 ? `${message.text.slice(0, 600)}…` : message.text,
  }))
}

function buildTitleUserPrompt(messages, existingTitles) {
  const transcript = messages
    .map((message) => `${message.role === 'model' ? 'Sparrow' : 'User'}: ${message.text}`)
    .join('\n')
  const avoidBlock = existingTitles.length > 0
    ? `\n\nExisting titles to avoid repeating or closely matching:\n${existingTitles.map((title) => `- ${title}`).join('\n')}`
    : ''
  return `Conversation:\n${transcript}${avoidBlock}\n\nWrite one short, unique 2-5 word title:`
}

async function resolveProviderChoice(rawProvider) {
  if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
    if (typeof rawProvider !== 'string' || !['gemini', 'magnitude'].includes(rawProvider.toLowerCase())) {
      return { error: 'Provider must be "magnitude" or "gemini".', provider: null, preprobedMagnitude: null }
    }
    return { error: '', provider: rawProvider.toLowerCase(), preprobedMagnitude: null }
  }
  if (configuredDefaultProvider === 'magnitude' || configuredDefaultProvider === 'gemini') {
    return { error: '', provider: configuredDefaultProvider, preprobedMagnitude: null }
  }
  const preprobedMagnitude = await probeMagnitude()
  return {
    error: '',
    provider: resolveDefaultProvider(preprobedMagnitude, getGeminiStatus()),
    preprobedMagnitude,
  }
}

async function generateTitleWithGemini(userPrompt, response) {
  const apiKey = getGeminiApiKey()
  if (!apiKey) {
    return respond(response, 503, {
      error: 'Gemini is not configured yet. Add GEMINI_API_KEY to the .env file and restart the app.',
    })
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), geminiChatTimeoutMs)
  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: titleSystemPrompt }],
          },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { maxOutputTokens: geminiTitleMaxTokens },
        }),
      },
    )
    const result = await readUpstreamJson(upstream)
    if (!upstream.ok) {
      const providerMessage = result?.error?.message
      console.warn(`[api/title] Gemini HTTP ${upstream.status}:`, typeof providerMessage === 'string' ? providerMessage : 'unknown error')
      return respond(response, upstream.status === 429 ? 429 : 502, {
        error: typeof providerMessage === 'string' ? `Gemini title error: ${providerMessage}` : 'Gemini could not generate a title.',
      })
    }

    const rawText = result?.candidates?.[0]?.content?.parts
      ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
    const title = sanitizeTitle(rawText)
    if (!title) {
      console.warn('[api/title] Gemini returned an empty title.')
      return respond(response, 502, { error: 'Gemini returned an empty title.' })
    }
    return respond(response, 200, { title, provider: 'gemini', model: geminiModel })
  } catch (error) {
    if (error.name === 'AbortError') {
      console.warn('[api/title] Gemini title request timed out.')
      return respond(response, 504, { error: 'Gemini title request timed out.' })
    }
    console.warn('[api/title] Gemini title request failed:', error.message)
    return respond(response, 502, { error: 'Could not reach Gemini for title generation.' })
  } finally {
    clearTimeout(timeout)
  }
}

async function generateTitleWithMagnitude(userPrompt, response, preprobedStatus = null) {
  let activeModel = configuredMagnitudeModel
  if (!activeModel) {
    const status = preprobedStatus ?? await probeMagnitude()
    if (status.status !== 'ready' || !status.model) {
      console.warn('[api/title] Magnitude unavailable:', status.status)
      return respond(response, 503, { error: status.message })
    }
    activeModel = status.model
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), magnitudeChatTimeoutMs)
  try {
    const requestBody = {
      model: activeModel,
      messages: [
        { role: 'system', content: titleSystemPrompt },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: magnitudeTitleMaxTokens,
      reasoning_effort: 'none',
    }
    let upstream = await fetch(`${magnitudeBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(requestBody),
    })

    if (upstream.status === 400) {
      console.warn('[api/title] Magnitude rejected reasoning_effort="none" with HTTP 400; retrying without it.')
      const fallbackBody = { ...requestBody }
      delete fallbackBody.reasoning_effort
      upstream = await fetch(`${magnitudeBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(fallbackBody),
      })
    }

    const result = await readUpstreamJson(upstream)
    if (!upstream.ok) {
      const providerMessage = result?.error?.message || result?.message
      console.warn(`[api/title] Magnitude HTTP ${upstream.status}:`, typeof providerMessage === 'string' ? providerMessage : 'unknown error')
      return respond(response, 502, {
        error: typeof providerMessage === 'string' && providerMessage.trim()
          ? `Magnitude title error: ${providerMessage.trim()}`
          : 'Magnitude could not generate a title.',
      })
    }

    const choice = result?.choices?.[0]
    const rawContent = extractOpenAIContent(choice?.message?.content)
    const title = sanitizeTitle(rawContent)
    if (!title) {
      if (choice?.finish_reason === 'length') {
        console.warn(`[api/title] Magnitude exhausted max_tokens=${magnitudeTitleMaxTokens} (finish_reason=length).`)
        return respond(response, 502, {
          error: `Magnitude ran out of token budget (${magnitudeTitleMaxTokens} tokens) before returning a title.`,
        })
      }
      console.warn('[api/title] Magnitude returned an empty title.')
      return respond(response, 502, { error: 'Magnitude returned an empty title.' })
    }
    return respond(response, 200, { title, provider: 'magnitude', model: activeModel })
  } catch (error) {
    if (error.name === 'AbortError') {
      console.warn('[api/title] Magnitude title request timed out.')
      return respond(response, 504, { error: 'Magnitude title request timed out.' })
    }
    console.warn('[api/title] Magnitude title request failed:', error.message)
    return respond(response, 503, { error: `Could not reach Magnitude at ${magnitudeBaseUrl} for title generation.` })
  } finally {
    clearTimeout(timeout)
  }
}

async function handleTitle(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return respond(response, 405, { error: 'Use POST to generate a title.' })
  }

  let payload
  try {
    payload = await readJson(request)
  } catch (error) {
    return respond(response, error.status || 400, { error: error.message })
  }

  if (!Array.isArray(payload?.messages) || payload.messages.length === 0 || payload.messages.length > 200) {
    return respond(response, 400, { error: 'Include between 1 and 200 messages.' })
  }

  const normalized = payload.messages
    .map((message) => {
      const role = message?.role === 'assistant' ? 'model' : message?.role
      const text = typeof message?.text === 'string' ? message.text.trim() : ''
      return { role, text }
    })
    .filter((message) => ['user', 'model'].includes(message.role) && message.text)

  if (normalized.length === 0) {
    return respond(response, 400, { error: 'Include at least one non-empty message.' })
  }

  const existingTitles = Array.isArray(payload?.existingTitles)
    ? payload.existingTitles
        .map((item) => (typeof item === 'string' ? item.replace(/\s+/g, ' ').trim().slice(0, 60) : ''))
        .filter(Boolean)
        .slice(0, 50)
    : []

  const { error, provider, preprobedMagnitude } = await resolveProviderChoice(payload?.provider)
  if (error || !provider) {
    return respond(response, 400, { error })
  }

  const prompt = buildTitleUserPrompt(selectTitleMessages(normalized), existingTitles)
  if (provider === 'magnitude') {
    return generateTitleWithMagnitude(prompt, response, preprobedMagnitude)
  }
  return generateTitleWithGemini(prompt, response)
}

async function handleChat(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return respond(response, 405, { error: 'Use POST to send a message.' })
  }

  let payload
  try {
    payload = await readJson(request)
  } catch (error) {
    return respond(response, error.status || 400, { error: error.message })
  }

  if (!Array.isArray(payload?.messages) || payload.messages.length === 0 || payload.messages.length > 40) {
    return respond(response, 400, { error: 'Include between 1 and 40 messages.' })
  }

  const messages = payload.messages.map((message) => ({
    role: message?.role,
    text: typeof message?.text === 'string' ? message.text.trim() : '',
  }))
  if (messages.some((message) => !['user', 'model'].includes(message.role) || !message.text || message.text.length > 8_000)) {
    return respond(response, 400, { error: 'Each message must be text no longer than 8,000 characters.' })
  }
  if (messages[messages.length - 1].role !== 'user') {
    return respond(response, 400, { error: 'The conversation must end with your message.' })
  }

  let provider = payload?.provider
  let preprobedMagnitude = null
  if (provider !== undefined && provider !== null && provider !== '') {
    if (typeof provider !== 'string' || !['gemini', 'magnitude'].includes(provider.toLowerCase())) {
      return respond(response, 400, { error: 'Provider must be "magnitude" or "gemini".' })
    }
    provider = provider.toLowerCase()
  } else if (configuredDefaultProvider === 'magnitude' || configuredDefaultProvider === 'gemini') {
    provider = configuredDefaultProvider
  } else {
    preprobedMagnitude = await probeMagnitude()
    provider = resolveDefaultProvider(preprobedMagnitude, getGeminiStatus())
  }

  if (provider === 'magnitude') {
    return callMagnitude(messages, response, preprobedMagnitude)
  }
  return callGemini(messages, response)
}

async function serveFile(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return respond(response, 405, { error: 'Method not allowed.' })
  }

  const dist = path.join(root, 'dist')
  let requestedPath
  try {
    requestedPath = decodeURIComponent(pathname)
  } catch {
    return respond(response, 400, { error: 'Invalid path encoding.' })
  }

  if (requestedPath === '/') requestedPath = '/index.html'
  let filePath = path.resolve(dist, `.${requestedPath}`)
  if (!filePath.startsWith(`${dist}${path.sep}`)) {
    return respond(response, 400, { error: 'Invalid path.' })
  }

  try {
    if (!(await stat(filePath)).isFile()) throw new Error('Not a file')
  } catch {
    filePath = path.join(dist, 'index.html')
  }

  try {
    const file = await readFile(filePath)
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(request.method === 'HEAD' ? undefined : file)
  } catch {
    respond(response, 404, { error: 'Build the app with npm run build before starting the production server.' })
  }
}

const server = createServer((request, response) => {
  let pathname
  try {
    pathname = new URL(request.url, 'http://localhost').pathname
  } catch {
    return respond(response, 400, { error: 'Invalid request URL.' })
  }

  if (pathname === '/health' || pathname.startsWith('/api/')) {
    const cors = applyCors(request, response)
    if (request.method === 'OPTIONS') {
      if (!cors.allowed) {
        return respond(response, 403, { error: 'Origin not allowed.' })
      }
      response.writeHead(204)
      return response.end()
    }
  }

  if (pathname === '/health') return handleHealth(request, response)
  if (pathname === '/api/providers') return handleProviders(request, response)
  if (pathname === '/api/chat') {
    if (request.method === 'POST' && !checkRateLimit(request, response, 'chat', chatRateLimitPerMin)) {
      return undefined
    }
    return handleChat(request, response)
  }
  if (pathname === '/api/title') {
    if (request.method === 'POST' && !checkRateLimit(request, response, 'title', titleRateLimitPerMin)) {
      return undefined
    }
    return handleTitle(request, response)
  }
  return serveFile(request, response, pathname)
})

server.listen(port, host, () => {
  console.log(`Sparrow API listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`)
})

let shuttingDown = false
function gracefulShutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`Received ${signal}; closing Sparrow server...`)
  const forceTimer = setTimeout(() => process.exit(1), 10_000)
  forceTimer.unref?.()
  server.close(() => {
    clearTimeout(forceTimer)
    process.exit(0)
  })
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT', () => gracefulShutdown('SIGINT'))
