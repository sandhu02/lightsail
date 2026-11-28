/**
 * Gemini REST helpers: Files API (resumable upload, poll, delete) and
 * generateContent with retry on rate limits (429) / overload (503).
 */

const BASE = 'https://generativelanguage.googleapis.com'

function normalizeGeminiModel(model) {
  let selected = String(model || 'gemini-2.5-flash').trim()
  if (selected && !selected.startsWith('gemini-') && !selected.startsWith('models/')) {
    selected = `gemini-${selected}`
  }
  return selected
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** Parses "retryDelay": "17s" from a Gemini 429 error body, if present. */
function parseRetryDelayMs(bodyText) {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(bodyText || '')
  return m ? Math.ceil(parseFloat(m[1]) * 1000) : null
}

class GeminiRateLimitError extends Error {
  constructor(message, { daily = false } = {}) {
    super(message)
    this.name = 'GeminiRateLimitError'
    this.daily = daily
  }
}

/**
 * Resumable upload of a file buffer to the Gemini Files API.
 * @returns {Promise<{ name: string, uri: string, mimeType: string, state: string }>}
 */
async function uploadFile({ apiKey, buffer, mimeType, displayName = 'lightsail_upload' }) {
  const startRes = await fetch(`${BASE}/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(buffer.length),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ file: { display_name: displayName } })
  })
  if (!startRes.ok) {
    throw new Error(`Gemini upload failed to start (${startRes.status}): ${await startRes.text()}`)
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url')
  if (!uploadUrl) throw new Error('Gemini upload failed: no upload URL returned.')

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(buffer.length),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize'
    },
    body: buffer
  })
  if (!uploadRes.ok) {
    throw new Error(`Gemini upload failed (${uploadRes.status}): ${await uploadRes.text()}`)
  }
  const data = await uploadRes.json()
  if (!data?.file?.uri) throw new Error('Gemini upload failed: no file URI returned.')
  return data.file
}

/** Polls a file until it is ACTIVE. Throws on FAILED or timeout. */
async function waitForFileActive({ apiKey, file, timeoutMs = 180000, intervalMs = 2000 }) {
  let state = file.state
  const deadline = Date.now() + timeoutMs
  while (state !== 'ACTIVE') {
    if (state === 'FAILED') throw new Error('Gemini could not process this video.')
    if (Date.now() > deadline) throw new Error('Timed out waiting for Gemini to process the video.')
    await sleep(intervalMs)
    const res = await fetch(`${BASE}/v1beta/${file.name}?key=${encodeURIComponent(apiKey)}`)
    if (res.ok) {
      const data = await res.json()
      state = data.state
    }
  }
  return file
}

async function deleteFile({ apiKey, name }) {
  if (!name) return
  try {
    await fetch(`${BASE}/v1beta/${name}?key=${encodeURIComponent(apiKey)}`, { method: 'DELETE' })
  } catch (_) {}
}

/**
 * generateContent with retry on 429/503.
 * @param {Object} opts
 * @param {(info: {waitMs: number, attempt: number}) => void} [opts.onRetry]
 * @returns {Promise<string>} text of the first candidate
 */
async function generateContent({ apiKey, model, body, maxRetries = 2, onRetry }) {
  if (!apiKey) throw new Error('Gemini API key is missing.')
  const endpoint = `${BASE}/v1beta/models/${encodeURIComponent(normalizeGeminiModel(model))}:generateContent?key=${encodeURIComponent(apiKey)}`

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })

    if (res.ok) {
      const data = await res.json()
      const parts = data?.candidates?.[0]?.content?.parts || []
      return parts.map(p => p.text || '').join('').trim()
    }

    const errText = await res.text()
    const retryable = res.status === 429 || res.status === 503
    const daily = res.status === 429 && /per.?day|PerDay|daily/i.test(errText)

    if (!retryable || daily || attempt >= maxRetries) {
      if (res.status === 429) {
        throw new GeminiRateLimitError(
          daily
            ? 'Your Gemini free-tier daily quota is used up. It resets at midnight Pacific time — your recording is kept so you can retry later.'
            : 'Gemini rate limit reached (too many requests per minute). Wait a minute and press Retry.',
          { daily }
        )
      }
      throw new Error(`Gemini request failed (${res.status}): ${errText.slice(0, 400)}`)
    }

    const waitMs = Math.min(60000, parseRetryDelayMs(errText) || (attempt + 1) * 15000)
    if (onRetry) onRetry({ waitMs, attempt: attempt + 1 })
    await sleep(waitMs)
  }
}

module.exports = {
  normalizeGeminiModel,
  uploadFile,
  waitForFileActive,
  deleteFile,
  generateContent,
  GeminiRateLimitError
}
