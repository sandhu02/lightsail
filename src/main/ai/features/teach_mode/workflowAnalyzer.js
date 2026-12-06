/**
 * Turns a recording (event log + frames) or an uploaded video into a draft workflow using Gemini.
 */

const crypto = require('crypto')
const { nativeImage } = require('electron')
const geminiFiles = require('../../core/geminiFiles')
const { ANALYZER_SYSTEM_PROMPT, buildLiveUserText, VIDEO_USER_TEXT, RESPONSE_SCHEMA } = require('./analyzerPrompts')
const { actionsToPromptText, countActions } = require('./eventNormalizer')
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

async function callAnalyzer({ settings, userParts, onRetry }) {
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

/**
 * Converts the raw model JSON into a validated draft workflow, linking recorded targets.
 */
function buildDraft(modelJson, { source, actions = [], fallbackStartUrl = '' }) {
  if (!modelJson || typeof modelJson !== 'object') {
    return { valid: false, reason: 'The AI returned an unreadable result. Please try again.' }
  }
  if (modelJson.valid === false) {
    return { valid: false, reason: String(modelJson.reason || 'No repeatable task was found in this recording.') }
  }

  const actionById = new Map(actions.map(a => [a.id, a]))
  const parameters = Array.isArray(modelJson.parameters) ? modelJson.parameters.map(p => ({ ...p, key: toParamKey(p.key || p.label) })) : []
  let secretCount = 0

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

    // Sensitive inputs must never carry a literal value
    if (step.action === 'type' && sources.some(a => a.sensitive)) {
      const hasPlaceholder = step.value && new RegExp(PARAM_PATTERN.source).test(step.value)
      if (!hasPlaceholder) {
        secretCount += 1
        const key = secretCount === 1 ? 'password' : `secret_${secretCount}`
        step.value = `{{${key}}}`
        parameters.push({ key, label: secretCount === 1 ? 'Password' : `Secret ${secretCount}`, defaultValue: '', sensitive: true })
      } else {
        const key = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/.exec(step.value)[1]
        const p = parameters.find(x => x.key === key)
        if (p) { p.sensitive = true; p.defaultValue = '' }
      }
    }
    return step
  })

  try {
    const workflow = validateWorkflow({
      name: modelJson.name,
      description: modelJson.description,
      source,
      startUrl: /^https?:/i.test(modelJson.startUrl || '') ? modelJson.startUrl : fallbackStartUrl,
      parameters,
      steps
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
 * @param {number}   opts.startedAt
 * @param {{ apiKey: string, model: string }} opts.settings
 * @param {Function} [opts.onRetry]
 * @returns {Promise<AnalysisResult>}
 */
async function analyzeRecording({ actions, frames, audio = [], startedAt, settings, onRetry }) {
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
  return { ...buildDraft(modelJson, { source: 'recording', actions, fallbackStartUrl }), thumbnail }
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
