// Provider/model helpers shared by the three AI settings cards (Auto-Nav, Voice, Teach Mode).
// Each card's state slice has the same shape: { provider, model, providers: [{ id, label, defaultModel, models: [{ id, label }] }], keyStatus }.

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function getProviderOptions(sectionState) {
  return Array.isArray(sectionState?.providers) ? sectionState.providers : []
}

export function getProviderById(sectionState, providerId) {
  return getProviderOptions(sectionState).find(provider => provider.id === providerId) || getProviderOptions(sectionState)[0] || null
}

/** [{ id, label }] — also accepts plain string ids. */
export function getModelOptions(sectionState, providerId) {
  return (getProviderById(sectionState, providerId)?.models || [])
    .map(model => (typeof model === 'string' ? { id: model, label: model } : model))
}

export function getDefaultModel(sectionState, providerId) {
  return getProviderById(sectionState, providerId)?.defaultModel || ''
}

export function hasSavedKey(sectionState, providerId) {
  return Boolean(sectionState?.keyStatus?.[providerId])
}

/** Model to show after the provider dropdown changes: the saved model for the saved provider, else the default. */
export function modelForProvider(sectionState, providerId) {
  if (providerId === sectionState?.savedProvider && sectionState?.savedModel) return sectionState.savedModel
  return getDefaultModel(sectionState, providerId)
}

/**
 * Model picker markup: a dropdown of the provider's models, or a text box for a
 * provider without a list (Custom). A saved id missing from the list stays selectable.
 */
export function modelControlHtml(id, sectionState, providerId, value) {
  const models = getModelOptions(sectionState, providerId)
  const current = String(value || '').trim()
  if (!models.length) {
    return `<input id="${id}" type="text" value="${escapeAttr(current)}" placeholder="Model id" autocomplete="off" />`
  }
  const options = models.map(model => `<option value="${escapeAttr(model.id)}" ${model.id === current ? 'selected' : ''}>${escapeAttr(model.label || model.id)}</option>`)
  if (current && !models.some(model => model.id === current)) {
    options.unshift(`<option value="${escapeAttr(current)}" selected>${escapeAttr(current)} (saved)</option>`)
  }
  return `<select id="${id}" aria-label="Model">${options.join('')}</select>`
}

// Voice card aliases (same shapes)
export const getVoiceProviderOptions = getProviderOptions
export const getVoiceModelOptions = getModelOptions
export const hasSavedVoiceKey = hasSavedKey

export function getDefaultVoiceModel(voiceState, providerId) {
  return getDefaultModel(voiceState, providerId) || (providerId === 'openai' ? 'gpt-transcribe' : 'gemini-3.5-transcribe')
}
