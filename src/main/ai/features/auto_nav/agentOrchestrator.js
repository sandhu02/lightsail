/**
 * Agent Orchestrator for Auto-Navigation Agent.
 * Runs the ReAct-style agentic loop (Observe -> Think -> Act -> Repeat).
 */

const { MAX_STEPS, AGENT_STATUS, STEP_STATUS } = require('./autoNavTypes')
const { TOOL_DEFINITIONS, CAPTCHA_TOOL } = require('./toolDefinitions')
const { detectCaptcha, waitForCaptcha, mentionsCaptcha } = require('./captchaGate')
const { SYSTEM_PROMPT, CAPTCHA_RULE, buildStepPrompt, buildGoalPrompt } = require('./promptTemplates')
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
   * Pauses the run while the user solves a CAPTCHA in the task tab (in-page prompt, see captchaGate.js).
   * Brings the task tab forward, flashes the window if it isn't focused and shows the pause in the panel.
   * @param {Electron.WebContents} webContents
   * @param {{ step: number, explicit: boolean, reason?: string }} opts - explicit: the model asked (or gave up on a CAPTCHA)
   */
  async _waitForHuman(webContents, { step, explicit, reason = '' }) {
    // Automatic pauses get their own entry in the step feed; explicit ones update the tool step itself
    const entry = explicit ? { step, tool: 'wait_for_captcha' } : { step, key: 'captcha-' + step, label: 'Paused', tool: 'captcha' }
    const win = this.tabs.win
    let shown = false
    const result = await waitForCaptcha(webContents, {
      signal: this.controller.signal,
      task: this.taskName,
      reason,
      explicit,
      onShow: () => {
        shown = true
        const tab = this.tabs.getTabByWebContentsId(webContents.id)
        if (tab && this.tabs.activeTabId !== tab.id) this.tabs.switchTab(tab.id)
        if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true)
        this.onStatusChange({ status: AGENT_STATUS.WAITING })
        this.onStepUpdate({
          ...entry,
          status: STEP_STATUS.WAITING,
          message: 'Solve the CAPTCHA on the page. The task continues once it is solved.',
          timestamp: Date.now()
        })
      }
    })
    if (result.outcome === 'stop') {
      this.stopSummary = 'Task stopped from the CAPTCHA prompt.'
      this.stop()
    }
    if (result.outcome === 'timeout') this.captchaTimedOut = true
    if (shown) {
      if (win && !win.isDestroyed()) win.flashFrame(false)
      if (!this.aborted) this.onStatusChange({ status: AGENT_STATUS.RUNNING })
      if (!explicit) {
        const resumed = result.outcome === 'solved' || result.outcome === 'continued'
        this.onStepUpdate({
          ...entry,
          status: resumed ? STEP_STATUS.DONE : STEP_STATUS.ERROR,
          result: {
            solved: 'CAPTCHA solved. Continuing the task.',
            continued: 'You pressed Continue. Resuming the task.',
            timeout: 'Nobody solved the CAPTCHA within 10 minutes. Continuing without it.'
          }[result.outcome] || 'Stopped while waiting for the CAPTCHA.',
          timestamp: Date.now()
        })
      }
    }
    return result
  }

  /** Tool result for wait_for_captcha, or for a done(success=false) that blamed a CAPTCHA (fromDone). */
  async _captchaToolResult(webContents, step, reason, fromDone) {
    const { outcome, label } = await this._waitForHuman(webContents, { step, explicit: true, reason })
    const prefix = fromDone ? 'Not done: ' : ''
    if (outcome === 'solved') {
      return { success: true, rejected: fromDone, message: `${prefix}the user solved the ${label || 'CAPTCHA'}. Continue the task from the current page (for example, submit the form again).` }
    }
    if (outcome === 'continued') {
      return { success: true, rejected: fromDone, message: `${prefix}the user completed the check and pressed Continue. Look at the page and continue the task.` }
    }
    if (outcome === 'timeout') return { success: false, message: 'Nobody solved the CAPTCHA within 10 minutes.' }
    return { success: false, message: 'Stopped while waiting for the CAPTCHA.' }
  }

  /** Whether a failed finish is really a CAPTCHA the user could solve. */
  async _captchaBlocks(webContents, summary) {
    if (this.captchaTimedOut) return false
    if (mentionsCaptcha(summary)) return true
    const state = await detectCaptcha(webContents)
    return Boolean(state?.captcha.present && !state.captcha.solved)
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
   * @param {boolean} [opts.waitForCaptcha] - Pause for the user whenever the task tab shows an unsolved CAPTCHA
   *        (in-page prompt), and offer the wait_for_captcha tool. Used by saved Teach Mode tasks.
   * @returns {Promise<import('./autoNavTypes').AgentResult>}
   */
  async run(prompt, opts = {}) {
    let webContents = opts.webContents || this.tabs.getActiveWebContents()
    const maxSteps = Number.isFinite(opts.maxSteps) && opts.maxSteps > 0 ? opts.maxSteps : MAX_STEPS
    const beforeStep = typeof opts.beforeStep === 'function' ? opts.beforeStep : null
    const captchaGate = Boolean(opts.waitForCaptcha)
    const tools = captchaGate ? [...TOOL_DEFINITIONS, CAPTCHA_TOOL] : TOOL_DEFINITIONS
    this.taskName = String(prompt || '').slice(0, 80)
    let captchaDoneRejections = 0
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
      { role: 'system', content: captchaGate ? SYSTEM_PROMPT + CAPTCHA_RULE : SYSTEM_PROMPT },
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

        // 0. A CAPTCHA on the page: pause until the user solves it (or presses Continue on the prompt)
        let human = null
        if (captchaGate) {
          human = await detectCaptcha(webContents)
          if (human?.captcha.present && !human.captcha.solved && !human.dismissed && !this.captchaTimedOut) {
            await this._waitForHuman(webContents, { step: currentStep, explicit: false })
            if (this.aborted) break
            human = await detectCaptcha(webContents)
          }
        }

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
          describeHumanCheck(human),
          stepContent
        ].filter(Boolean).join('\n\n')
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
            tools,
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

          // Giving up because of a CAPTCHA becomes a pause for the user instead (a few times per run)
          const doneBlockedByCaptcha = captchaGate && toolName === 'done' && toolArgs.success === false &&
            captchaDoneRejections < 3 && await this._captchaBlocks(webContents, toolArgs.summary)
          const captchaWait = doneBlockedByCaptcha || (captchaGate && toolName === 'wait_for_captcha')
          const displayTool = captchaWait ? 'wait_for_captcha' : toolName
          const displayArgs = doneBlockedByCaptcha ? { reason: toolArgs.summary } : toolArgs

          this.onStepUpdate({
            step: currentStep,
            tool: displayTool,
            args: displayArgs,
            status: STEP_STATUS.EXECUTING,
            timestamp: Date.now()
          })

          let actionResult
          if (captchaWait) {
            actionResult = await this._captchaToolResult(webContents, currentStep, displayArgs.reason, doneBlockedByCaptcha)
            if (actionResult.rejected) captchaDoneRejections++
          } else if (toolName === 'open_tab' && isUrlSafe(toolArgs.url)) {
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
            tool: displayTool,
            args: displayArgs,
            result: resultText,
            status: isSuccess ? STEP_STATUS.DONE : STEP_STATUS.ERROR,
            timestamp: Date.now()
          })

          activity.push(currentStep + '. ' + displayTool + ': ' + resultText.slice(0, 250))
          if (toolName === 'done' && !actionResult.rejected) {
            goalReached = actionResult.success
            this.status = goalReached ? AGENT_STATUS.COMPLETED : AGENT_STATUS.ERROR
            finalSummary = toolArgs.summary || resultText
            stepCount++
            break
          }

          // Allow the page time to respond to user action (load, re-render, AJAX)
          if (!['save_note', 'create_document', 'create_spreadsheet', 'save_document', 'read_text', 'wait'].includes(toolName) && !captchaWait) {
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
        if (this.stopSummary) finalSummary = this.stopSummary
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

/** One context line about a CAPTCHA on the page, for the model (empty when there is none). */
function describeHumanCheck(human) {
  const captcha = human?.captcha
  if (!captcha?.present) return ''
  if (captcha.solved) {
    return `Human verification: the ${captcha.label} on this page is solved by the user. Do not touch it; continue the task (for example, submit the form).`
  }
  if (human.dismissed) {
    return `Human verification: the user worked on the ${captcha.label} and pressed Continue (LightSail cannot confirm it). If the page still asks for it, call wait_for_captcha.`
  }
  return `Human verification: the ${captcha.label} on this page is not solved. Call wait_for_captcha before submitting the form it protects; never solve it yourself.`
}

module.exports = { AgentOrchestrator }
