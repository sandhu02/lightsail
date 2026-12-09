/**
 * Model lists shown in the Controls → AI Settings dropdowns.
 * Each model is { id, label }; `id` is what the provider API receives.
 */

// OpenAI GPT-6 family (Dec 2026): Luna $0.10/$0.50 per 1M tokens in/out, Terra $1/$5,
// Sol $2/$10, Astra $8/$40. GPT-4.1 models shut down on Jan 14, 2027 (replacement: Luna).
const OPENAI_MODELS = [
  { id: 'gpt-6-luna', label: 'GPT-6 Luna (recommended, fast and low cost)' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (balanced)' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (stronger reasoning)' },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra (flagship, highest cost)' },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini (retiring Jan 14, 2027)' },
  { id: 'gpt-4.1', label: 'GPT-4.1 (retiring Jan 14, 2027)' }
]

const GEMINI_MODELS = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (lowest cost)' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' }
]

const AI_PROVIDER_CATALOG = {
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    defaultModel: 'gemini-2.5-flash',
    models: GEMINI_MODELS
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-6-luna',
    models: OPENAI_MODELS
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    defaultModel: '',
    models: []
  }
}

/**
 * Teach Mode: analysis of recordings (screenshots + narration) and replay of saved tasks.
 * GPT-6 Luna reads screenshots, follows the long structured-output schema and drives
 * the browser with tool calls at a fraction of the cost of the larger models.
 * OpenAI narration is transcribed first with gpt-transcribe; Gemini hears it directly.
 */
const TEACH_PROVIDER_CATALOG = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-6-luna',
    models: OPENAI_MODELS.filter(m => m.id.startsWith('gpt-6'))
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    defaultModel: 'gemini-2.5-flash',
    models: GEMINI_MODELS
  }
}

const DEFAULT_TEACH_PROVIDER_ID = 'openai'

function getTeachProviderConfig(providerId) {
  return TEACH_PROVIDER_CATALOG[providerId] || TEACH_PROVIDER_CATALOG[DEFAULT_TEACH_PROVIDER_ID]
}

function summarize(catalog) {
  return Object.values(catalog).map(provider => ({
    id: provider.id,
    label: provider.label,
    defaultModel: provider.defaultModel,
    models: provider.models.map(m => ({ ...m }))
  }))
}

function getTeachProviderSummaries() {
  return summarize(TEACH_PROVIDER_CATALOG)
}

const DEFAULT_PROVIDER_ID = 'gemini'

const DEFAULT_AI_SETTINGS = {
  provider: DEFAULT_PROVIDER_ID,
  model: AI_PROVIDER_CATALOG[DEFAULT_PROVIDER_ID].defaultModel
}

function getProviderConfig(providerId) {
  return AI_PROVIDER_CATALOG[providerId] || AI_PROVIDER_CATALOG[DEFAULT_PROVIDER_ID]
}

function getProviderSummaries() {
  return summarize(AI_PROVIDER_CATALOG)
}

const VOICE_PROVIDER_CATALOG = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    defaultModel: 'gemini-3.5-transcribe',
    models: [
      { id: 'gemini-3.5-transcribe', label: 'Gemini 3.5 Transcribe (recommended)' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }
    ]
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-transcribe',
    models: [
      { id: 'gpt-transcribe', label: 'GPT Transcribe (recommended)' },
      { id: 'whisper-1', label: 'Whisper (retiring Feb 26, 2027)' }
    ]
  }
}

const DEFAULT_VOICE_PROVIDER_ID = 'gemini'

const DEFAULT_VOICE_SETTINGS = {
  provider: DEFAULT_VOICE_PROVIDER_ID,
  model: VOICE_PROVIDER_CATALOG[DEFAULT_VOICE_PROVIDER_ID].defaultModel
}

function getVoiceProviderConfig(providerId) {
  return VOICE_PROVIDER_CATALOG[providerId] || VOICE_PROVIDER_CATALOG[DEFAULT_VOICE_PROVIDER_ID]
}

function getVoiceProviderSummaries() {
  return summarize(VOICE_PROVIDER_CATALOG)
}

module.exports = {
  AI_PROVIDER_CATALOG,
  DEFAULT_AI_SETTINGS,
  DEFAULT_PROVIDER_ID,
  getProviderConfig,
  getProviderSummaries,
  VOICE_PROVIDER_CATALOG,
  DEFAULT_VOICE_SETTINGS,
  DEFAULT_VOICE_PROVIDER_ID,
  getVoiceProviderConfig,
  getVoiceProviderSummaries,
  TEACH_PROVIDER_CATALOG,
  DEFAULT_TEACH_PROVIDER_ID,
  getTeachProviderConfig,
  getTeachProviderSummaries
}

