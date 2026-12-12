/**
 * Turns a recording (event log + frames + narration) into a draft workflow with the
 * Teach Mode provider (OpenAI or Gemini). Uploaded videos are analyzed with Gemini.
 */

const crypto = require('crypto')
const { nativeImage } = require('electron')
const geminiFiles = require('../../core/geminiFiles')
const { generateStructuredWithOpenAI, transcribeWithOpenAI } = require('../../providers/openaiProvider')
const { ANALYZER_SYSTEM_PROMPT, buildLiveUserText, VIDEO_USER_TEXT, RESPONSE_SCHEMA } = require('./analyzerPrompts')
const { actionsToPromptText, countActions, looksLikeContentItem } = require('./eventNormalizer')
const { validateWorkflow, PARAM_PATTERN, toParamKey } = require('./workflowSchema')
const { LIMITS } = require('./teachModeTypes')

/**
 * @typedef {Object} AnalysisResult
 * @property {boolean} valid
 * @property {string=} reason
 * @property {Object=} workflow     - normalised draft (not yet saved)
 * @property {string=} thumbnail    - data: URL
 */

/** Picks ≤ N frames: one before each action, the final frame, then evenly spaced heartbeats. */
function selectFrames(actions, frames, max = LIMITS.MAX_FRAMES_PER_ANALYSIS) {
  if (!frames.length) return []
  const chosen = new Map() // frame index -> label

  for (const a of actions) {
    if (a.type === 'scroll') continue
    let best = -1
    for (let i = 0; i < frames.length; i++) {
      if (frames[i].t <= a.t + 150 && a.t - frames[i].t < 4000) best = i
    }
    if (best >= 0 && !chosen.has(best)) chosen.set(best, `Screenshot before ${a.id}`)
  }
  chosen.set(frames.length - 1, chosen.get(frames.length - 1) || 'Screenshot at the end of the recording')

  let picked = [...chosen.entries()].sort((a, b) => a[0] - b[0])
  if (picked.length > max) {
    // Keep the last frame, thin the rest evenly
    const step = picked.length / (max - 1)
    const thinned = []
    for (let i = 0; i < max - 1; i++) thinned.push(picked[Math.floor(i * step)])
    thinned.push(picked[picked.length - 1])
    picked = thinned
  } else {
    const free = max - picked.length
    const used = new Set(picked.map(p => p[0]))
    const spare = frames.map((_, i) => i).filter(i => !used.has(i))
    const stride = Math.max(1, Math.ceil(spare.length / Math.max(1, free)))
    for (let i = 0; i < spare.length && picked.length < max; i += stride) {
      picked.push([spare[i], 'Screenshot'])
    }
    picked.sort((a, b) => a[0] - b[0])
  }
  return picked.map(([idx, label]) => ({ frame: frames[idx], label }))
}

function makeThumbnail(frames) {
  if (!frames.length) return undefined
  try {
    const frame = frames[Math.floor(frames.length / 2)]
    const img = nativeImage.createFromBuffer(frame.jpeg).resize({ width: 480 })
    return `data:image/jpeg;base64,${img.toJPEG(60).toString('base64')}`
  } catch (_) {
    return undefined
  }
}

function parseJson(text) {
  const cleaned = String(text || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim()
  return JSON.parse(cleaned)
}

/** Gemini's OpenAPI-subset schema (upper-case types) as standard JSON Schema. */
function toJsonSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toJsonSchema)
  if (!schema || typeof schema !== 'object') return schema
  const out = {}
  for (const [key, value] of Object.entries(schema)) {
    out[key] = key === 'type' && typeof value === 'string' ? value.toLowerCase() : toJsonSchema(value)
  }
  return out
}

/**
 * OpenAI path. Screenshots go in as images; narration clips are transcribed first
 * (GPT-6 models take text and images, not audio) and placed where the clip was.
 */
async function callOpenAIAnalyzer({ settings, userParts, onRetry }) {
  const content = await Promise.all(userParts.map(async part => {
    if (part.text !== undefined) return { type: 'input_text', text: part.text }
    const { mimeType, data } = part.inlineData || {}
    if (/^image\//.test(mimeType || '')) {
      return { type: 'input_image', image_url: `data:${mimeType};base64,${data}`, detail: 'high' }
    }
    if (/^audio\//.test(mimeType || '')) {
      const transcript = await transcribeWithOpenAI({ apiKey: settings.apiKey, buffer: Buffer.from(data, 'base64'), mimeType })
      return { type: 'input_text', text: `Transcript: ${transcript ? `"${transcript}"` : '(no speech detected)'}` }
    }
    throw new Error('This input type needs Gemini. Switch Teach Mode to Gemini in Controls → AI Settings.')
  }))

  const request = () => generateStructuredWithOpenAI({
    apiKey: settings.apiKey,
    model: settings.model,
    instructions: ANALYZER_SYSTEM_PROMPT,
    content,
    schema: toJsonSchema(RESPONSE_SCHEMA),
    schemaName: 'taught_workflow',
    onRetry
  })
  try {
    return parseJson(await request())
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err
    return parseJson(await request()) // one retry on unreadable output
  }
}

async function callAnalyzer({ settings, userParts, onRetry }) {
  if (settings.provider === 'openai') return callOpenAIAnalyzer({ settings, userParts, onRetry })

  const body = {
    systemInstruction: { parts: [{ text: ANALYZER_SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: userParts }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA
    }
  }

  const text = await geminiFiles.generateContent({ apiKey: settings.apiKey, model: settings.model, body, onRetry })
  try {
    return parseJson(text)
  } catch (_) {
    // One retry asking for valid JSON only
    body.contents.push({ role: 'model', parts: [{ text }] }, { role: 'user', parts: [{ text: 'That was not valid JSON. Return only the JSON object matching the schema.' }] })
    const retryText = await geminiFiles.generateContent({ apiKey: settings.apiKey, model: settings.model, body, onRetry })
    return parseJson(retryText)
  }
}

const HIDDEN_MENTION = { password: 'the saved password', code: 'the verification code (the user types it)' }

/** Replaces {{key}} placeholders for a password / code: a value that is only that becomes a secret step. */
function unhideSecrets(step, hiddenKeys) {
  const only = step.value ? /^\s*\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\s*$/.exec(step.value) : null
  if (step.action === 'type' && only && hiddenKeys.has(only[1])) {
    step.secret = hiddenKeys.get(only[1])
    step.value = undefined
  }
  const mention = text => String(text).replace(new RegExp(PARAM_PATTERN.source, 'g'), (whole, key) => (
    hiddenKeys.has(key) ? HIDDEN_MENTION[hiddenKeys.get(key)] : whole
  ))
  for (const field of ['value', 'description', 'selectionRule', 'url']) {
    if (step[field]) step[field] = mention(step[field])
  }
}

/**
 * Converts the raw model JSON into a validated draft workflow, linking recorded targets.
 * signIns: { origin, username } of the passwords typed while teaching (the passwords stay in main).
 */
function buildDraft(modelJson, { source, actions = [], fallbackStartUrl = '', signIns = [] }) {
  if (!modelJson || typeof modelJson !== 'object') {
    return { valid: false, reason: 'The AI returned an unreadable result. Please try again.' }
  }
  if (modelJson.valid === false) {
    return { valid: false, reason: String(modelJson.reason || 'No repeatable task was found in this recording.') }
  }

  const actionById = new Map(actions.map(a => [a.id, a]))
  const parameters = Array.isArray(modelJson.parameters) ? modelJson.parameters.map(p => ({ ...p, key: toParamKey(p.key || p.label) })) : []
  let secretCount = 0
  const hiddenKeys = new Map() // {{key}} the model used for a password / code -> 'password' | 'code'

  const steps = (Array.isArray(modelJson.steps) ? modelJson.steps : []).map(raw => {
    const step = {
      id: crypto.randomUUID(),
      action: raw.action,
      description: raw.description,
      url: raw.url,
      value: raw.value,
      pressEnter: Boolean(raw.pressEnter)
    }

    const sources = (Array.isArray(raw.sourceEvents) ? raw.sourceEvents : [])
      .map(id => actionById.get(String(id).trim()))
      .filter(Boolean)
    const src = [...sources].reverse().find(a => a.el)

    if (raw.output) step.output = raw.output

    // Run-dependent items (an email, a search result, ...) are picked by rule on each run.
    // The model decides this from the narration; a long-text list row is a safety net.
    const dynamic = Boolean(raw.dynamic) || (step.action === 'click' && looksLikeContentItem(src?.el))
    if (dynamic) {
      step.dynamic = true
      step.selectionRule = raw.selectionRule || ''
      step.example = raw.exampleValue || src?.el?.text || ''
    } else {
      const target = {}
      if (raw.targetText) target.text = raw.targetText
      if (raw.targetRole) target.role = raw.targetRole
      if (src?.el) {
        if (!target.text && src.el.text) target.text = src.el.text
        if (src.el.ariaLabel) target.ariaLabel = src.el.ariaLabel
        if (src.el.placeholder) target.placeholder = src.el.placeholder
        if (src.el.selectors?.length) target.selectors = src.el.selectors
      }
      if (Object.keys(target).length) step.target = target
    }

    // Sensitive inputs never carry a literal value. A password is filled in from the saved sign-in
    // and a verification code is typed by the user on each run, so neither is a run-time input.
    const hidden = step.action === 'type' ? sources.find(a => a.sensitive) : null
    if (hidden) {
      const kind = hidden.el?.sensitiveKind
      const placeholder = step.value ? new RegExp(PARAM_PATTERN.source).exec(step.value) : null
      if (kind === 'password' || kind === 'code') {
        if (placeholder) hiddenKeys.set(placeholder[1], kind)
        step.secret = kind
        step.value = undefined
      } else if (!placeholder) {
        // Card details and other masked values: asked on every run, never saved
        secretCount += 1
        const [base, name] = kind === 'card' ? ['card_details', 'Card details'] : ['secret_value', 'Secret value']
        const key = secretCount === 1 ? base : `${base}_${secretCount}`
        step.value = `{{${key}}}`
        parameters.push({ key, label: secretCount === 1 ? name : `${name} ${secretCount}`, defaultValue: '', sensitive: true })
      } else {
        const p = parameters.find(x => x.key === placeholder[1])
        if (p) { p.sensitive = true; p.defaultValue = '' }
      }
    }
    return step
  })

  // A sensitive parameter the model still made for a recorded password or code (for example in a task
  // step) is replaced by a mention of it: validateWorkflow then drops the unreferenced parameter.
  const recordedKinds = new Set(actions.filter(a => a.sensitive).map(a => a.el?.sensitiveKind))
  for (const p of parameters) {
    if (!p.sensitive || hiddenKeys.has(p.key)) continue
    const words = `${p.key} ${p.label || ''}`
    if (recordedKinds.has('password') && /pass|pwd|\bpin\b/i.test(words)) hiddenKeys.set(p.key, 'password')
    else if (recordedKinds.has('code') && /otp|code|2fa|mfa/i.test(words)) hiddenKeys.set(p.key, 'code')
  }
  if (hiddenKeys.size) steps.forEach(step => unhideSecrets(step, hiddenKeys))

  try {
    const workflow = validateWorkflow({
      name: modelJson.name,
      description: modelJson.description,
      source,
      startUrl: /^https?:/i.test(modelJson.startUrl || '') ? modelJson.startUrl : fallbackStartUrl,
      parameters,
      guidelines: modelJson.guidelines,
      steps,
      signIns
    })
    return { valid: true, workflow }
  } catch (err) {
    return { valid: false, reason: err.message }
  }
}

/**
 * @param {Object} opts
 * @param {Object[]} opts.actions   - normalised actions
 * @param {Object[]} opts.frames    - { t, reason, jpeg }
 * @param {Object[]} [opts.signIns] - { origin, username, password } typed while teaching (only origin and username are used)
 * @param {number}   opts.startedAt
 * @param {{ apiKey: string, model: string }} opts.settings
 * @param {Function} [opts.onRetry]
 * @returns {Promise<AnalysisResult>}
 */
async function analyzeRecording({ actions, frames, audio = [], signIns = [], startedAt, settings, onRetry }) {
  const thumbnail = makeThumbnail(frames)

  // Local pre-check: do not spend an API request on an obviously empty recording
  if (!audio.length && countActions(actions) < LIMITS.MIN_ACTIONS) {
    return {
      valid: false,
      thumbnail,
      reason: 'Not enough actions were recorded. Perform at least two steps of the task (for example: search, then click a result).'
    }
  }

  const parts = [{ text: buildLiveUserText(actionsToPromptText(actions, startedAt)) }]
  for (const { frame, label } of selectFrames(actions, frames)) {
    parts.push({ text: label })
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: frame.jpeg.toString('base64') } })
  }

  for (const clip of audio.sort((a, b) => a.offset - b.offset)) {
    const source = clip.source === 'mic' ? 'Microphone narration' : 'Device audio'
    parts.push({ text: source + ' starting ' + (clip.offset / 1000).toFixed(1) + ' seconds into the recording.' })
    parts.push({ inlineData: { mimeType: 'audio/webm', data: clip.bytes.toString('base64') } })
  }

  const modelJson = await callAnalyzer({ settings, userParts: parts, onRetry })
  const fallbackStartUrl = (actions.find(a => a.type === 'navigate') || actions.find(a => /^https?:/i.test(a.url || '')) || {}).url || ''
  const savedSignIns = signIns.map(({ origin, username }) => ({ origin, username })) // never the password
  return { ...buildDraft(modelJson, { source: 'recording', actions, fallbackStartUrl, signIns: savedSignIns }), thumbnail }
}

/**
 * @param {Object} opts
 * @param {Buffer} opts.buffer
 * @param {string} opts.mimeType
 * @param {{ apiKey: string, model: string }} opts.settings
 * @param {(phase: string) => void} [opts.onPhase]
 * @param {Function} [opts.onRetry]
 * @returns {Promise<AnalysisResult>}
 */
async function analyzeVideo({ buffer, mimeType, settings, onPhase = () => {}, onRetry }) {
  let file = null
  try {
    onPhase('uploading')
    file = await geminiFiles.uploadFile({ apiKey: settings.apiKey, buffer, mimeType, displayName: 'lightsail_teach_recording' })
    onPhase('processing')
    await geminiFiles.waitForFileActive({ apiKey: settings.apiKey, file })
    onPhase('analyzing')
    const modelJson = await callAnalyzer({
      settings,
      onRetry,
      userParts: [
        { fileData: { mimeType: file.mimeType || mimeType, fileUri: file.uri } },
        { text: VIDEO_USER_TEXT }
      ]
    })
    return buildDraft(modelJson, { source: 'upload' })
  } finally {
    if (file?.name) geminiFiles.deleteFile({ apiKey: settings.apiKey, name: file.name })
  }
}

module.exports = { analyzeRecording, analyzeVideo, selectFrames, buildDraft }
