import {
  getDefaultModel,
  hasSavedKey,
  modelControlHtml,
  modelForProvider
} from './aiConfig.js'

/**
 * The three AI cards (Auto-Navigation, Teach Mode, Voice) share one binder.
 * Each card config names its DOM ids, its state slice and the bridge calls it uses.
 */
const CARDS = {
  ai: {
    slice: 'ai',
    prefix: 'ai',
    saveLabel: 'Save',
    update: settings => window.aiSettings.update(settings),
    setKey: (provider, key) => window.aiSettings.setApiKey(provider, key),
    clearKey: provider => window.aiSettings.clearApiKey(provider),
    messages: {
      savedWithKey: 'Provider, model, and API key saved.',
      saved: 'Provider and model saved.',
      cleared: 'Saved API key removed for this provider.',
      failed: 'Unable to save AI settings.'
    }
  },
  teach: {
    slice: 'teach',
    prefix: 'teach',
    saveLabel: 'Save Teach Mode',
    update: settings => window.aiSettings.updateTeachSettings(settings),
    // Teach Mode shares the provider keys with the Auto-Navigation card
    setKey: (provider, key) => window.aiSettings.setApiKey(provider, key),
    clearKey: null,
    messages: {
      savedWithKey: 'Teach Mode provider, model, and API key saved.',
      saved: 'Teach Mode provider and model saved.',
      failed: 'Unable to save Teach Mode settings.'
    }
  },
  voice: {
    slice: 'voice',
    prefix: 'voice',
    saveLabel: 'Save Voice',
    update: settings => window.aiSettings.updateVoiceSettings(settings),
    setKey: (provider, key) => window.aiSettings.setVoiceApiKey(provider, key),
    clearKey: provider => window.aiSettings.clearVoiceApiKey(provider),
    messages: {
      savedWithKey: 'Voice provider, model, and API key saved.',
      saved: 'Voice provider and model saved.',
      cleared: 'Saved API key removed for this voice provider.',
      failed: 'Unable to save voice settings.'
    }
  }
}

const byId = id => document.getElementById(id)

function sliceOf(state, card) {
  state[card.slice] = state[card.slice] || {}
  return state[card.slice]
}

function setStatus(state, card, message, tone = 'info') {
  const slice = sliceOf(state, card)
  slice.statusMessage = message
  slice.statusTone = tone
  const statusEl = byId(`${card.prefix}-settings-status`)
  if (!statusEl) return
  statusEl.hidden = !message
  statusEl.textContent = message || ''
  statusEl.dataset.tone = tone
}

function updateKeyStatusChip(state, card) {
  const chip = byId(`${card.prefix}-key-status-chip`)
  if (!chip) return
  const slice = sliceOf(state, card)
  const isConfigured = hasSavedKey(slice, slice.provider)
  chip.textContent = isConfigured ? 'Configured' : 'Not set'
  chip.dataset.status = isConfigured ? 'configured' : 'missing'
}

function setSavingState(state, card, isSaving) {
  const slice = sliceOf(state, card)
  slice.isSaving = isSaving
  const saveBtn = byId(`${card.prefix}-settings-save-btn`)
  const clearKeyBtn = byId(`${card.prefix}-settings-clear-key-btn`)
  if (saveBtn) {
    saveBtn.disabled = isSaving
    saveBtn.textContent = isSaving ? 'Saving...' : card.saveLabel
  }
  if (clearKeyBtn) clearKeyBtn.disabled = isSaving || !hasSavedKey(slice, slice.provider)
}

function renderModelControl(state, card, model) {
  const container = byId(`${card.prefix}-model-control`)
  const slice = sliceOf(state, card)
  if (container) container.innerHTML = modelControlHtml(`${card.prefix}-model-input`, slice, slice.provider, model)
}

function applySlice(target, source, fallbackProvider) {
  if (!source) return
  target.provider = source.provider || target.provider || fallbackProvider
  target.model = source.model || target.model
  target.providers = Array.isArray(source.providers) ? source.providers : (target.providers || [])
  target.keyStatus = source.keyStatus || {}
  // What is stored in settings, as opposed to what the dropdowns currently show
  target.savedProvider = target.provider
  target.savedModel = target.model
}

function applyRendererSnapshot(state, snapshot) {
  state.ai = state.ai || {}
  applySlice(state.ai, snapshot, 'gemini')
  state.voice = state.voice || {}
  applySlice(state.voice, snapshot.voice, 'gemini')
  state.teach = state.teach || {}
  applySlice(state.teach, snapshot.teach, 'openai')
}

async function saveCard(state, card) {
  const providerSelect = byId(`${card.prefix}-provider-select`)
  const modelInput = byId(`${card.prefix}-model-input`)
  const apiKeyInput = byId(`${card.prefix}-api-key-input`)
  if (!providerSelect || !modelInput || !apiKeyInput) return

  const slice = sliceOf(state, card)
  const provider = providerSelect.value
  const model = String(modelInput.value || '').trim() || getDefaultModel(slice, provider)
  const apiKey = apiKeyInput.value.trim()

  setSavingState(state, card, true)
  setStatus(state, card, '')
  try {
    applyRendererSnapshot(state, await card.update({ provider, model }))
    if (apiKey) {
      applyRendererSnapshot(state, await card.setKey(provider, apiKey))
      apiKeyInput.value = ''
    }
    setStatus(state, card, apiKey ? card.messages.savedWithKey : card.messages.saved, 'success')
    renderModelControl(state, card, slice.model)
    // A provider key is shared between cards: refresh every chip
    Object.values(CARDS).forEach(other => updateKeyStatusChip(state, other))
  } catch (error) {
    setStatus(state, card, error.message || card.messages.failed, 'error')
  } finally {
    setSavingState(state, card, false)
  }
}

async function clearCardKey(state, card) {
  if (!card.clearKey) return
  setSavingState(state, card, true)
  setStatus(state, card, '')
  try {
    applyRendererSnapshot(state, await card.clearKey(sliceOf(state, card).provider))
    setStatus(state, card, card.messages.cleared, 'success')
    Object.values(CARDS).forEach(other => updateKeyStatusChip(state, other))
  } catch (error) {
    setStatus(state, card, error.message || 'Unable to clear the API key.', 'error')
  } finally {
    setSavingState(state, card, false)
  }
}

function bindCard(state, card) {
  const providerSelect = byId(`${card.prefix}-provider-select`)
  const saveBtn = byId(`${card.prefix}-settings-save-btn`)
  if (!providerSelect || !saveBtn) return

  providerSelect.addEventListener('change', () => {
    const slice = sliceOf(state, card)
    slice.provider = providerSelect.value
    renderModelControl(state, card, modelForProvider(slice, slice.provider))
    updateKeyStatusChip(state, card)
    setSavingState(state, card, false)
  })
  saveBtn.addEventListener('click', () => saveCard(state, card))
  byId(`${card.prefix}-settings-clear-key-btn`)?.addEventListener('click', () => clearCardKey(state, card))

  updateKeyStatusChip(state, card)
  setSavingState(state, card, Boolean(sliceOf(state, card).isSaving))
}

export async function hydrateAiSettingsState(state) {
  if (!window.aiSettings?.get) return
  try {
    applyRendererSnapshot(state, await window.aiSettings.get())
  } catch (error) {
    state.ai.statusMessage = error.message || 'Unable to load AI settings.'
    state.ai.statusTone = 'error'
  }
}

export function bindAiSettingsSection(state) {
  bindCard(state, CARDS.ai)
}

export function bindTeachSettingsSection(state) {
  bindCard(state, CARDS.teach)
}

export function bindVoiceSettingsSection(state) {
  bindCard(state, CARDS.voice)
}
