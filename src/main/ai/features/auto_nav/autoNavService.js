/**
 * Auto-Navigation Service (Main Process IPC entry point).
 * Manages the lifecycle of autonomous navigation sessions.
 */

const { AgentOrchestrator } = require('./agentOrchestrator')

class AutoNavService {
  /**
   * @param {import('../../TabsManager')} tabs
   * @param {import('../../settings/aiSettingsService').AISettingsService} aiSettingsService
   * @param {Electron.BrowserWindow} win
   */
  constructor(tabs, aiSettingsService, win) {
    this.tabs = tabs
    this.aiSettingsService = aiSettingsService
    this.win = win
    this.currentOrchestrator = null
    this.isRunning = false
  }

  async _getAutoNavSettings() {
    const settings = await this.aiSettingsService.getExecutionSettings()

    if (settings.provider === 'openai' || settings.provider === 'gemini') {
      if (!settings.apiKey) {
        const providerName = settings.provider === 'openai' ? 'OpenAI' : 'Gemini'
        throw new Error(`${providerName} API key is missing. Please set your ${providerName} API key in Controls > AI Settings.`)
      }
      return settings
    }

    // When global provider is 'custom' (used for custom university Ask AI server):
    // Check if user has an existing Gemini or OpenAI API key saved in secrets
    const geminiKey = await this.aiSettingsService.secretsStore.getApiKey('gemini')
    if (geminiKey) {
      const geminiModel = this.aiSettingsService.settingsStore?.getModelForProvider?.('gemini')
        || settings.model
        || 'gemini-2.5-flash'
      return {
        provider: 'gemini',
        model: geminiModel,
        apiKey: geminiKey
      }
    }

    const openaiKey = await this.aiSettingsService.secretsStore.getApiKey('openai')
    if (openaiKey) {
      const openaiModel = this.aiSettingsService.settingsStore?.getModelForProvider?.('openai')
        || settings.model
        || 'gpt-4.1-mini'
      return {
        provider: 'openai',
        model: openaiModel,
        apiKey: openaiKey
      }
    }

    throw new Error(
      'Auto-Navigation requires an AI provider with tool/function calling support (Gemini or OpenAI). The "custom" provider only supports Ask AI chat. Please switch provider to Gemini or OpenAI and enter an API key in Controls > AI Settings.'
    )
  }

  /**
   * Starts an autonomous navigation session with the given prompt.
   *
   * @param {string} prompt - Natural language goal
   * @returns {Promise<import('./autoNavTypes').AgentResult>}
   */
  async start(prompt) {
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error('Please enter a goal or task to perform.')
    }

    if (this.isRunning) {
      throw new Error('An agent is already running. Stop it first.')
    }

    const activeWebContents = this.tabs.getActiveWebContents()
    if (!activeWebContents) {
      throw new Error('No active browser tab found.')
    }

    // Resolve compatible AI execution settings
    const executionSettings = await this._getAutoNavSettings()

    this.isRunning = true

    const orchestrator = new AgentOrchestrator({
      tabs: this.tabs,
      aiSettingsService: this.aiSettingsService,
      executionSettings,
      onStepUpdate: (stepData) => {
        this._send('agent:step', stepData)
      },
      onStatusChange: (statusData) => {
        this._send('agent:status', statusData)
      }
    })


    this.currentOrchestrator = orchestrator

    try {
      return await orchestrator.run(prompt.trim())
    } finally {
      this.isRunning = false
      this.currentOrchestrator = null
    }
  }

  /**
   * Settings for running saved Teach Mode tasks: OpenAI is preferred (keeps the
   * Gemini free-tier quota for recording analysis); falls back to the normal
   * Auto-Navigate resolution if no OpenAI key is stored.
   */
  async _getWorkflowRunSettings() {
    const openaiKey = await this.aiSettingsService.secretsStore.getApiKey('openai')
    if (openaiKey) {
      // Use the explicitly saved OpenAI model; never fall back to the shared
      // "model" key, which may hold a Gemini model name.
      const stored = this.aiSettingsService.settingsStore?.store?.get?.('model_openai')
      const model = typeof stored === 'string' && stored.trim() && !stored.startsWith('gemini') ? stored.trim() : 'gpt-4.1-mini'
      return { provider: 'openai', model, apiKey: openaiKey }
    }
    return this._getAutoNavSettings()
  }

  /**
   * Runs a saved Teach Mode workflow in a new tab.
   *
   * @param {import('../teach_mode/workflowSchema').Workflow} workflow
   * @param {Record<string,string>} params - run-time parameter values
   * @param {Object} [hooks]
   * @param {(info: {tabId: number}) => void} [hooks.onStarted]
   * @returns {Promise<import('./autoNavTypes').AgentResult & {tabId: number}>}
   */
  async startWorkflow(workflow, params = {}, hooks = {}) {
    if (this.isRunning) throw new Error('Another task is already running. Stop it first.')
    const { prepareRun } = require('../teach_mode/workflowRunner')
    const plan = prepareRun(workflow, params)
    const executionSettings = await this._getWorkflowRunSettings()

    this.isRunning = true
    try {
      const tabId = this.tabs.createTab(workflow.startUrl, false, true)
      const webContents = this.tabs.tabs.get(tabId)?.view?.webContents
      if (!webContents) throw new Error('Could not open a tab for this task.')
      await waitForLoad(webContents, 15000)
      if (hooks.onStarted) hooks.onStarted({ tabId })

      const orchestrator = new AgentOrchestrator({
        tabs: this.tabs,
        aiSettingsService: this.aiSettingsService,
        executionSettings,
        onStepUpdate: (stepData) => this._send('agent:step', stepData),
        onStatusChange: (statusData) => this._send('agent:status', statusData)
      })
      this.currentOrchestrator = orchestrator

      const result = await orchestrator.run(workflow.name, {
        webContents,
        goalPrompt: plan.goalPrompt,
        maxSteps: plan.maxSteps,
        beforeStep: plan.beforeStep
      })
      return { ...result, tabId }
    } finally {
      this.isRunning = false
      this.currentOrchestrator = null
    }
  }

  /**
   * Stops any currently running agent session.
   */
  stop() {
    if (this.currentOrchestrator) {
      this.currentOrchestrator.stop()
    }
  }

  _send(channel, data) {
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send(channel, data)
    }
  }
}

function waitForLoad(webContents, timeoutMs) {
  return new Promise(resolve => {
    if (!webContents || webContents.isDestroyed()) return resolve()
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        webContents.removeListener('did-finish-load', finish)
        webContents.removeListener('did-fail-load', finish)
      } catch (_) {}
      // Give client-side scripts a moment to render
      setTimeout(resolve, 800)
    }
    const timer = setTimeout(finish, timeoutMs)
    webContents.once('did-finish-load', finish)
    webContents.once('did-fail-load', finish)
  })
}

module.exports = { AutoNavService }
