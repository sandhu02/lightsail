const { AISettingsStore } = require('./aiSettingsStore')
const { AISecretsStore } = require('./aiSecretsStore')
const { getProviderSummaries, getVoiceProviderSummaries, getTeachProviderSummaries } = require('./aiCatalog')

class AISettingsService {
  constructor({
    settingsStore = new AISettingsStore(),
    secretsStore = new AISecretsStore()
  } = {}) {
    this.settingsStore = settingsStore
    this.secretsStore = secretsStore
  }

  async getSettingsForRenderer() {
    const settings = this.settingsStore.getSettings()
    const keyStatus = await this.secretsStore.getKeyStatusMap()
    const voiceSettings = this.settingsStore.getVoiceSettings()
    const voiceKeyStatus = await this.secretsStore.getVoiceKeyStatusMap()
    const teachSettings = this.settingsStore.getTeachSettings()
    const teachProviders = getTeachProviderSummaries()
    const teachKeyStatus = Object.fromEntries(await Promise.all(
      teachProviders.map(async p => [p.id, Boolean(await this.getTeachApiKey(p.id))])
    ))

    return {
      ...settings,
      providers: getProviderSummaries(),
      keyStatus,
      voice: {
        ...voiceSettings,
        providers: getVoiceProviderSummaries(),
        keyStatus: voiceKeyStatus
      },
      teach: {
        ...teachSettings,
        providers: teachProviders,
        keyStatus: teachKeyStatus
      }
    }
  }

  async updateTeachSettings(partialSettings = {}) {
    this.settingsStore.updateTeachSettings(partialSettings)
    return this.getSettingsForRenderer()
  }

  /**
   * Teach Mode shares the provider keys: the main key for that provider first, then
   * the voice key for the same provider.
   */
  async getTeachApiKey(provider) {
    const order = provider === 'gemini'
      ? [() => this.secretsStore.getVoiceApiKey('gemini'), () => this.secretsStore.getApiKey('gemini')]
      : [() => this.secretsStore.getApiKey('openai'), () => this.secretsStore.getVoiceApiKey('openai')]
    for (const read of order) {
      const key = await read()
      if (key) return key
    }
    return ''
  }

  /**
   * Provider, model and key for Teach Mode analysis and saved-task runs.
   * @param {'openai'|'gemini'} [provider] - defaults to the selected Teach provider
   */
  async getTeachExecutionSettings(provider) {
    const selected = this.settingsStore.getTeachSettings()
    const id = provider || selected.provider
    const model = id === selected.provider ? selected.model : this.settingsStore.getTeachModelFor(id)
    return { provider: id, model, apiKey: await this.getTeachApiKey(id) }
  }

  async updateSettings(partialSettings = {}) {
    this.settingsStore.updateSettings(partialSettings)
    return this.getSettingsForRenderer()
  }

  async setApiKey(provider, apiKey) {
    await this.secretsStore.setApiKey(provider, apiKey)
    return this.getSettingsForRenderer()
  }

  async clearApiKey(provider) {
    await this.secretsStore.clearApiKey(provider)
    return this.getSettingsForRenderer()
  }

  async updateVoiceSettings(partialSettings = {}) {
    this.settingsStore.updateVoiceSettings(partialSettings)
    return this.getSettingsForRenderer()
  }

  async setVoiceApiKey(provider, apiKey) {
    await this.secretsStore.setVoiceApiKey(provider, apiKey)
    return this.getSettingsForRenderer()
  }

  async clearVoiceApiKey(provider) {
    await this.secretsStore.clearVoiceApiKey(provider)
    return this.getSettingsForRenderer()
  }

  async getExecutionSettings() {
    const settings = this.settingsStore.getSettings()
    const apiKey = await this.secretsStore.getApiKey(settings.provider)

    return {
      ...settings,
      apiKey
    }
  }

  async getVoiceExecutionSettings() {
    const voiceSettings = this.settingsStore.getVoiceSettings()
    let apiKey = await this.secretsStore.getVoiceApiKey(voiceSettings.provider)
    if (!apiKey) {
      // Fallback to same-provider general key if available
      apiKey = await this.secretsStore.getApiKey(voiceSettings.provider)
    }

    return {
      ...voiceSettings,
      apiKey: apiKey || ''
    }
  }
}

module.exports = { AISettingsService }

