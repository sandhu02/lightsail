/**
 * OpenAI provider.
 *
 * Tool calling and structured output use the Responses API: GPT-6 models only
 * support function calling there (Chat Completions allows it only with reasoning
 * switched off). The agent keeps building Chat-Completions-style messages; they are
 * converted here, the same way the Gemini provider converts them.
 */

const { setTimeout: sleep } = require('node:timers/promises')

const API_BASE = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-6-luna'
const DEFAULT_TRANSCRIBE_MODEL = 'gpt-transcribe'

/** Reasoning models reject `temperature` and accept `reasoning.effort`. */
function isReasoningModel(model) {
  return /^(gpt-[5-9]|o\d)/i.test(String(model || ''))
}

function requireKey(apiKey) {
  if (!apiKey) throw new Error('OpenAI API key is missing. Set it in Controls > AI Settings.')
}

async function readError(response) {
  const body = await response.text()
  let message = body
  try {
    message = JSON.parse(body)?.error?.message || body
  } catch (_) {}
  return `OpenAI request failed (${response.status}): ${String(message).slice(0, 400)}`
}

/** Sampling settings that suit the model family. */
function samplingFor(model, effort) {
  return isReasoningModel(model) ? { reasoning: { effort } } : { temperature: 0.2 }
}

/** POST /v1/responses. Retries 429/503 (not quota exhaustion) when maxRetries > 0. */
async function createResponse({ apiKey, body, signal, maxRetries = 0, onRetry }) {
  requireKey(apiKey)
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${API_BASE}/responses`, {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ store: false, ...body })
    })
    if (response.ok) return response.json()

    const message = await readError(response)
    const retryable = (response.status === 429 || response.status === 503) && !/insufficient_quota|billing/i.test(message)
    if (!retryable || attempt >= maxRetries) throw new Error(message)
    const waitMs = (attempt + 1) * 15000
    if (onRetry) onRetry({ waitMs, attempt: attempt + 1 })
    await sleep(waitMs, undefined, { signal })
  }
}

/** Concatenated output_text of a Responses API result (the REST API has no output_text shortcut). */
function responseText(data) {
  return (Array.isArray(data?.output) ? data.output : [])
    .filter(item => item.type === 'message')
    .flatMap(item => item.content || [])
    .filter(part => part.type === 'output_text')
    .map(part => part.text || '')
    .join('')
    .trim()
}

function toResponsesInput(messages) {
  const input = []
  for (const msg of messages || []) {
    if (msg.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: msg.tool_call_id, output: String(msg.content ?? '') })
      continue
    }
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      if (msg.content) input.push({ role: 'assistant', content: String(msg.content) })
      for (const call of msg.tool_calls) {
        const args = call.function?.arguments
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.function?.name,
          arguments: typeof args === 'string' ? args : JSON.stringify(args || {})
        })
      }
      continue
    }
    input.push({ role: msg.role === 'system' ? 'developer' : msg.role, content: String(msg.content ?? '') })
  }
  return input
}

function toResponsesTools(tools) {
  return (tools || []).map(t => (t.function
    ? { type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters }
    : t))
}

async function generateWithOpenAI({ apiKey, model, systemPrompt, userPrompt }) {
  requireKey(apiKey)
  const selectedModel = model || DEFAULT_MODEL
  const response = await fetch(`${API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: selectedModel,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      ...(isReasoningModel(selectedModel) ? { reasoning_effort: 'low' } : { temperature: 0.2 })
    })
  })

  if (!response.ok) throw new Error(await readError(response))

  const data = await response.json()
  return data?.choices?.[0]?.message?.content?.trim() || ''
}

async function generateWithOpenAITools({ apiKey, model, messages, tools, signal }) {
  const selectedModel = model || DEFAULT_MODEL
  const data = await createResponse({
    apiKey,
    signal,
    body: {
      model: selectedModel,
      input: toResponsesInput(messages),
      tools: toResponsesTools(tools),
      tool_choice: 'auto',
      parallel_tool_calls: false,
      // Low effort keeps each of the up-to-300 browser steps quick and cheap
      ...samplingFor(selectedModel, 'low')
    }
  })

  const call = (Array.isArray(data?.output) ? data.output : []).find(item => item.type === 'function_call')
  if (call) {
    let parsedArgs = {}
    try {
      parsedArgs = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : call.arguments || {}
    } catch (_) {
      parsedArgs = {}
    }
    return {
      type: 'tool_call',
      toolCallId: call.call_id,
      toolName: call.name,
      toolArgs: parsedArgs,
      rawResponse: data
    }
  }

  return { type: 'text', text: responseText(data), rawResponse: data }
}

/**
 * One multimodal request that must return JSON matching `schema` (JSON Schema).
 * @param {Object} opts
 * @param {Object[]} opts.content - Responses input parts (input_text / input_image)
 * @returns {Promise<string>} the JSON text
 */
async function generateStructuredWithOpenAI({ apiKey, model, instructions, content, schema, schemaName = 'result', effort = 'medium', onRetry }) {
  const selectedModel = model || DEFAULT_MODEL
  const data = await createResponse({
    apiKey,
    onRetry,
    maxRetries: 2,
    body: {
      model: selectedModel,
      instructions,
      input: [{ role: 'user', content }],
      text: { format: { type: 'json_schema', name: schemaName, schema, strict: false } },
      ...samplingFor(selectedModel, effort)
    }
  })
  return responseText(data)
}

/** Speech-to-text for a recorded clip (webm/ogg/wav/mp3/m4a, up to 25 MB). */
async function transcribeWithOpenAI({ apiKey, buffer, mimeType = 'audio/webm', model = DEFAULT_TRANSCRIBE_MODEL, prompt }) {
  requireKey(apiKey)
  const clean = String(mimeType).split(';')[0]
  const ext = clean.includes('wav') ? 'wav' : clean.includes('ogg') ? 'ogg' : clean.includes('mp4') || clean.includes('m4a') ? 'm4a' : clean.includes('mpeg') ? 'mp3' : 'webm'
  const form = new FormData()
  form.append('file', new Blob([buffer], { type: clean }), `clip.${ext}`)
  form.append('model', model)
  if (prompt) form.append('prompt', prompt)

  const response = await fetch(`${API_BASE}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form
  })
  if (!response.ok) throw new Error(await readError(response))
  const data = await response.json()
  return String(data?.text || '').trim()
}

module.exports = {
  generateWithOpenAI,
  generateWithOpenAITools,
  generateStructuredWithOpenAI,
  transcribeWithOpenAI,
  isReasoningModel,
  DEFAULT_MODEL,
  DEFAULT_TRANSCRIBE_MODEL
}
