/**
 * Agent Orchestrator for Auto-Navigation Agent.
 * Runs the ReAct-style agentic loop (Observe -> Think -> Act -> Repeat).
 */

const { MAX_STEPS, AGENT_STATUS, STEP_STATUS } = require('./autoNavTypes')
const { TOOL_DEFINITIONS } = require('./toolDefinitions')
const { SYSTEM_PROMPT, buildStepPrompt, buildGoalPrompt } = require('./promptTemplates')
const { buildDOMSnapshot, snapshotToText, cleanupMarkers } = require('./domSnapshotBuilder')
const { setTimeout: delay } = require('node:timers/promises')
const { ActionExecutor, isUrlSafe } = require('./actionExecutor')
const { generateWithTools } = require('../../core/llmGateway')
const { saveToDownloads } = require('../documents/officeDocuments')

class AgentOrchestrator {
  /**
   * @param {Object} deps
   * @param {import('../../TabsManager')} deps.tabs              - TabManager instance
   * @param {import('../../settings/aiSettingsService').AISettingsService} deps.aiSettingsService  - For retrieving provider/key
   * @param {Function} deps.onStepUpdate      - Callback to send step updates to renderer
   * @param {Function} deps.onStatusChange    - Callback to send status changes to renderer
   */
  constructor({ tabs, aiSettingsService, executionSettings, onStepUpdate, onStatusChange }) {
    this.tabs = tabs
    this.aiSettingsService = aiSettingsService
    this.executionSettings = executionSettings || null
    this.onStepUpdate = onStepUpdate || (() => {})
    this.onStatusChange = onStatusChange || (() => {})
    this.aborted = false
    this.controller = new AbortController()
    this.status = AGENT_STATUS.IDLE
  }

  /**
   * Gracefully stops the running agent loop.
   */
  stop() {
    this.aborted = true
    this.controller.abort()
  }

  /**
   * Starts the autonomous navigation agent loop.
   *
   * @param {string} prompt - User's natural-language goal
   * @param {Object} [opts]
   * @param {Electron.WebContents} [opts.webContents] - Tab to drive (defaults to the active tab)
   * @param {string} [opts.goalPrompt]   - Overrides the default goal message (used by Teach Mode tasks)
   * @param {number} [opts.maxSteps]     - Overrides MAX_STEPS
   * @param {(ctx: {webContents: Electron.WebContents, step: number, executedActions: {tool: string, success: boolean}[]}) => Promise<string|null>} [opts.beforeStep]
   *        Optional hook whose returned text is appended to each step prompt
   * @returns {Promise<import('./autoNavTypes').AgentResult>}
   */
  async run(prompt, opts = {}) {
    let webContents = opts.webContents || this.tabs.getActiveWebContents()
    const maxSteps = Number.isFinite(opts.maxSteps) && opts.maxSteps > 0 ? opts.maxSteps : MAX_STEPS
    const beforeStep = typeof opts.beforeStep === 'function' ? opts.beforeStep : null
    const executedActions = []
    if (!webContents || webContents.isDestroyed()) {
      throw new Error('No active browser tab found to navigate')
    }

    this.status = AGENT_STATUS.RUNNING
    this.onStatusChange({ status: AGENT_STATUS.RUNNING })

    // Handler for dismissing alert/confirm/prompt dialogs automatically
    const onDialog = (event, dialog) => {
      try {
        event.preventDefault()
        dialog.dismiss()
      } catch (err) {}
    }
    const onWillPreventUnload = (event) => {
      try {
        event.preventDefault()
      } catch (err) {}
    }

    try {
      webContents.on('dialog', onDialog)
    } catch (e) {}
    try {
      webContents.on('will-prevent-unload', onWillPreventUnload)
    } catch (e) {}

    const executor = new ActionExecutor(webContents)
    const rootId = this.tabs.getTabByWebContentsId(webContents.id)?.id
    const taskTabs = new Set([rootId])
    let nextTab = null
    const onChild = (parentId, childId) => {
      if (!taskTabs.has(parentId)) return
      taskTabs.add(childId)
      if (this.tabs.tabs.get(parentId)?.view.webContents === webContents) nextTab = childId
    }
    this.tabs.on('tab-opened-from', onChild)
    // Retain complete call/result pairs. Old snapshots are never resubmitted.
    const recentTurns = []
    const activity = []
    let stepCount = 0
    let finalSummary = ''
    let goalReached = false
    let undeliveredDoneRejections = 0
    let runError = null

    const instructions = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: opts.goalPrompt || buildGoalPrompt(prompt) }
    ]

    try {
      await cleanupMarkers(webContents)

      while (!this.aborted && stepCount < maxSteps) {
        const currentStep = stepCount + 1
        for (const id of taskTabs) if (!this.tabs.tabs.has(id)) taskTabs.delete(id)
        if (webContents.isDestroyed() && !nextTab) nextTab = [...taskTabs].at(-1)
        if (nextTab && taskTabs.has(nextTab)) {
          await cleanupMarkers(webContents)
          webContents.removeListener('dialog', onDialog)
          webContents.removeListener('will-prevent-unload', onWillPreventUnload)
          webContents = this.tabs.tabs.get(nextTab).view.webContents
          this.tabs.switchTab(nextTab)
          webContents.on('dialog', onDialog)
          webContents.on('will-prevent-unload', onWillPreventUnload)
          executor.webContents = webContents
        }
        nextTab = null
        if (webContents.isDestroyed()) { runError = 'The task tab was closed.'; break }

        // 1. Observe: Capture DOM snapshot
        let snapshot = null
        try {
          snapshot = await buildDOMSnapshot(webContents)
        } catch (err) {
          if (this.aborted) break
          // If page was loading or transitioning, wait briefly and retry once
          await new Promise(r => setTimeout(r, 1200))
          if (this.aborted) break
          try {
            snapshot = await buildDOMSnapshot(webContents)
          } catch (retryErr) {
            runError = `Failed to inspect page: ${retryErr.message}`
            break
          }
        }

        if (this.aborted) break

        const snapshotText = snapshotToText(snapshot)
        let stepContent = buildStepPrompt(currentStep, snapshotText)
        if (beforeStep) {
          try {
            const hint = await beforeStep({ webContents, step: currentStep, executedActions })
            if (hint) stepContent += `\n\n${hint}`
          } catch (_) {}
        }
        const tabList = [...taskTabs].map(id => {
          const tab = this.tabs.tabs.get(id)
          return id + (tab.view.webContents === webContents ? ' (current)' : '') + ' ' + tab.title
        })
        const notes = [...executor.notes].map(([key, value]) => key + ': ' + value)
        const context = [
          'Step budget: ' + currentStep + '/' + maxSteps,
          'Task tabs: ' + tabList.join(', '),
          'Prepared document: ' + (executor.document?.name || 'none') + (executor.savedFiles.length ? ' (saved to Downloads: ' + executor.savedFiles.map(file => file.fileName).join(', ') + ')' : ''),
          'Working notes:\n' + (notes.join('\n') || '(empty)'),
          'Recent activity:\n' + activity.slice(-12).join('\n'),
          stepContent
        ].join('\n\n')
        const conversationHistory = [...instructions, ...recentTurns.flat(), { role: 'user', content: context }]

        // 2. Think: Call LLM with tool definitions
        this.onStepUpdate({
          step: currentStep,
          status: STEP_STATUS.THINKING,
          message: 'Analyzing page and deciding next action...',
          timestamp: Date.now()
        })

        let executionSettings = this.executionSettings
        if (!executionSettings) {
          try {
            const raw = await this.aiSettingsService.getExecutionSettings()
            if (raw.provider === 'openai' || raw.provider === 'gemini') {
              executionSettings = raw
            } else {
              const geminiKey = await this.aiSettingsService.secretsStore.getApiKey('gemini')
              if (geminiKey) {
                const geminiModel = this.aiSettingsService.settingsStore?.getModelForProvider?.('gemini') || raw.model || 'gemini-2.5-flash'
                executionSettings = { provider: 'gemini', model: geminiModel, apiKey: geminiKey }
              } else {
                const openaiKey = await this.aiSettingsService.secretsStore.getApiKey('openai')
                if (openaiKey) {
                  const openaiModel = this.aiSettingsService.settingsStore?.getModelForProvider?.('openai') || raw.model || 'gpt-6-luna'
                  executionSettings = { provider: 'openai', model: openaiModel, apiKey: openaiKey }
                } else {
                  throw new Error('Auto-Navigation requires Gemini or OpenAI. Please set an API key in Controls > AI Settings.')
                }
              }
            }
          } catch (err) {
            runError = `Failed to get AI settings: ${err.message}`
            break
          }
        }

        let llmResponse
        try {
          llmResponse = await generateWithTools({
            settings: executionSettings,
            messages: conversationHistory,
            tools: TOOL_DEFINITIONS,
            signal: this.controller.signal
          })
        } catch (err) {
          if (this.aborted) break
          runError = `AI provider error: ${err.message}`
          this.onStepUpdate({
            step: currentStep,
            status: STEP_STATUS.ERROR,
            result: runError,
            timestamp: Date.now()
          })
          break
        }

        if (this.aborted) break

        // 3. Act: Execute tool or handle thinking
        if (llmResponse.type === 'tool_call') {
          const toolName = llmResponse.toolName
          const toolArgs = llmResponse.toolArgs || {}
          const toolCallId = llmResponse.toolCallId || `call_${Date.now()}_${stepCount}`

          this.onStepUpdate({
            step: currentStep,
            tool: toolName,
            args: toolArgs,
            status: STEP_STATUS.EXECUTING,
            timestamp: Date.now()
          })

          let actionResult
          if (toolName === 'open_tab' && isUrlSafe(toolArgs.url)) {
            const source = this.tabs.getTabByWebContentsId(webContents.id)
            nextTab = this.tabs.createTab(toolArgs.url, Boolean(source?.isGhost), true)
            taskTabs.add(nextTab)
            actionResult = { success: true, message: 'Opened task tab ' + nextTab }
          } else if (toolName === 'switch_tab' && taskTabs.has(toolArgs.id) && this.tabs.tabs.has(toolArgs.id)) {
            nextTab = toolArgs.id
            actionResult = { success: true, message: 'Selected task tab ' + nextTab }
          } else if (toolName === 'switch_tab' || toolName === 'open_tab') {
            actionResult = { success: false, message: 'Choose a listed task tab or an absolute HTTP(S) URL.' }
          } else if (toolName === 'done' && toolArgs.success !== false && executor.document &&
            !executor.documentSaved && !executor.documentDelivered && undeliveredDoneRejections < 2) {
            // The model prepared a file but never put it anywhere: it exists only in memory.
            undeliveredDoneRejections++
            actionResult = {
              success: false,
              rejected: true,
              message: `Not done: ${executor.document.name} was only prepared in memory and has not been delivered. ` +
                'If the user named Google Docs, open https://docs.google.com/document/create, rename the title, click the document editor surface and call paste_content (no text) to insert it, then verify the text is visible. ' +
                'For Word for the web or a mail/upload site, paste_content or attach_document there. ' +
                'Only if the user just wanted a file, call save_document.'
            }
          } else {
            actionResult = await executor.execute(toolName, toolArgs)
          }

          const turn = [{ role: 'user', content: 'Step ' + currentStep + ' on ' + snapshot.title }, {
            role: 'assistant',
            tool_calls: [{
              id: toolCallId,
              ...(llmResponse.thoughtSignature ? { thoughtSignature: llmResponse.thoughtSignature } : {}),
              type: 'function',
              function: {
                name: toolName,
                arguments: JSON.stringify(toolArgs)
              }
            }]
          }, {
            role: 'tool',
            tool_call_id: toolCallId,
            name: toolName,
            content: JSON.stringify(actionResult)
          }]
          recentTurns.push(turn)
          if (recentTurns.length > 3) recentTurns.shift()

          const isSuccess = Boolean(actionResult.success)
          executedActions.push({ tool: toolName, success: isSuccess })
          const resultText = actionResult.message || (actionResult.error ? `Error: ${actionResult.error}` : 'Success')

          this.onStepUpdate({
            step: currentStep,
            tool: toolName,
            args: toolArgs,
            result: resultText,
            status: isSuccess ? STEP_STATUS.DONE : STEP_STATUS.ERROR,
            timestamp: Date.now()
          })

          activity.push(currentStep + '. ' + toolName + ': ' + resultText.slice(0, 250))
          if (toolName === 'done' && !actionResult.rejected) {
            goalReached = actionResult.success
            this.status = goalReached ? AGENT_STATUS.COMPLETED : AGENT_STATUS.ERROR
            finalSummary = toolArgs.summary || resultText
            stepCount++
            break
          }

          // Allow the page time to respond to user action (load, re-render, AJAX)
          if (!['save_note', 'create_document', 'create_spreadsheet', 'save_document', 'read_text', 'wait'].includes(toolName)) {
            await delay(750, undefined, { signal: this.controller.signal }).catch(() => {})
          }
        } else {
          // Plain text response from LLM
          activity.push('No action taken. Choose one tool for the next step.')

          this.onStepUpdate({
            step: currentStep,
            message: llmResponse.text || '',
            status: STEP_STATUS.THINKING,
            timestamp: Date.now()
          })
        }

        stepCount++
      }

      if (this.aborted) {
        this.status = AGENT_STATUS.STOPPED
      } else if (runError) {
        this.status = AGENT_STATUS.ERROR
      } else if (this.status === AGENT_STATUS.RUNNING && stepCount >= maxSteps) {
        this.status = AGENT_STATUS.MAX_STEPS_REACHED
        finalSummary = `Reached maximum limit of ${maxSteps} steps.`
      }
    } catch (error) {
      this.status = this.aborted ? AGENT_STATUS.STOPPED : AGENT_STATUS.ERROR
      if (!this.aborted) runError = error.message
    } finally {
      this.tabs.off('tab-opened-from', onChild)
      // Clean up event listeners and markers
      try {
        webContents.removeListener('dialog', onDialog)
      } catch (e) {}
      try {
        webContents.removeListener('will-prevent-unload', onWillPreventUnload)
      } catch (e) {}
      await cleanupMarkers(webContents)
    }

    let finalUrl = ''
    let finalTitle = ''
    try {
      if (!webContents.isDestroyed()) {
        finalUrl = webContents.getURL() || ''
        finalTitle = webContents.getTitle() || ''
      }
    } catch (e) {}

    // A prepared Word/Excel file that went nowhere (run stopped, failed or hit the step limit before
    // save_document / paste_content / attach_document) is kept in Downloads so the work isn't lost.
    if (executor.document && !executor.documentSaved && !executor.documentDelivered) {
      try {
        executor.savedFiles.push(await saveToDownloads(executor.document))
        executor.documentSaved = true
      } catch (err) {
        console.error('Failed to auto-save prepared document:', err)
      }
    }

    // Files the run saved to Downloads (shown as open/show chips in the panel)
    const files = executor.savedFiles.map(({ fileName, savePath }) => ({ fileName, savePath }))

    this.onStatusChange({
      status: this.status,
      summary: finalSummary || undefined,
      error: runError || undefined,
      files
    })

    return {
      status: this.status,
      totalSteps: stepCount,
      finalUrl,
      finalTitle,
      goalReached,
      summary: finalSummary || undefined,
      error: runError || undefined,
      files
    }
  }
}

module.exports = { AgentOrchestrator }
