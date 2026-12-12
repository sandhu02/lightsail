/**
 * Agent Orchestrator for Auto-Navigation Agent.
 * Runs the ReAct-style agentic loop (Observe -> Think -> Act -> Repeat).
 */

const { MAX_STEPS, AGENT_STATUS, STEP_STATUS } = require('./autoNavTypes')
const { TOOL_DEFINITIONS, CAPTCHA_TOOL } = require('./toolDefinitions')
const { detectCaptcha, waitForCaptcha, fillSignIn, mentionsCaptcha, mentionsSignIn } = require('./captchaGate')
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
   * Pauses the run while the user does what only they may do in the task tab: solve a CAPTCHA and/or
   * type a password or one-time code (in-page prompt, see captchaGate.js). Brings the task tab
   * forward, flashes the window if it isn't focused and shows the pause in the panel.
   * @param {Electron.WebContents} webContents
   * @param {{ step: number, explicit: boolean, reason?: string, secret?: false|'password'|'code', tool?: string }} opts
   *        explicit: the model asked, tried to type a secret or gave up (the pause updates that tool's step)
   */
  async _waitForHuman(webContents, { step, explicit, reason = '', secret = false, tool = 'wait_for_captcha' }) {
    // Automatic pauses get their own entry in the step feed; explicit ones update the tool step itself
    const entry = explicit ? { step, tool } : { step, key: 'captcha-' + step, label: 'Paused', tool: secret ? 'sign-in' : 'captcha' }
    const win = this.tabs.win
    let shown = false
    const result = await waitForCaptcha(webContents, {
      signal: this.controller.signal,
      task: this.taskName,
      reason,
      explicit,
      secret,
      onShow: () => {
        shown = true
        const tab = this.tabs.getTabByWebContentsId(webContents.id)
        if (tab && this.tabs.activeTabId !== tab.id) this.tabs.switchTab(tab.id)
        if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true)
        this.onStatusChange({ status: AGENT_STATUS.WAITING })
        this.onStepUpdate({
          ...entry,
          status: STEP_STATUS.WAITING,
          message: secret === 'code'
            ? 'Enter the verification code on the page, then press Continue. It is not sent to the AI.'
            : secret
              ? 'Enter your sign-in details on the page, then sign in or press Continue. Your password is not sent to the AI.'
              : 'Solve the CAPTCHA on the page. The task continues once it is solved.',
          timestamp: Date.now()
        })
      }
    })
    if (result.outcome === 'stop') {
      this.stopSummary = 'Task stopped from the in-page prompt.'
      this.stop()
    }
    if (result.outcome === 'timeout') this.humanTimedOut = true
    if (shown) {
      if (win && !win.isDestroyed()) win.flashFrame(false)
      if (!this.aborted) this.onStatusChange({ status: AGENT_STATUS.RUNNING })
      if (!explicit) {
        const resumed = result.outcome === 'solved' || result.outcome === 'continued'
        this.onStepUpdate({
          ...entry,
          status: resumed ? STEP_STATUS.DONE : STEP_STATUS.ERROR,
          result: {
            solved: secret ? 'Sign-in step done. Continuing the task.' : 'CAPTCHA solved. Continuing the task.',
            continued: 'You pressed Continue. Resuming the task.',
            timeout: 'Nobody responded within 10 minutes. Continuing without it.'
          }[result.outcome] || 'Stopped while waiting for you.',
          timestamp: Date.now()
        })
      }
    }
    return result
  }

  /**
   * Tool result after an explicit pause: wait_for_captcha, a type_text into a password / code field
   * (secret), or a done(success=false) that blamed a CAPTCHA or a missing sign-in (fromDone).
   */
  async _humanToolResult(webContents, step, { reason = '', fromDone = false, secret = false, tool }) {
    const { outcome, label } = await this._waitForHuman(webContents, { step, explicit: true, reason, secret, tool })
    const prefix = fromDone ? 'Not done: ' : ''
    const what = secret === 'code' ? 'the verification code' : 'their sign-in details'
    if (outcome === 'solved') {
      return {
        success: true,
        rejected: fromDone,
        message: secret
          ? `${prefix}the user entered ${what} and the page moved on. Continue the task from the current page.`
          : `${prefix}the user solved the ${label || 'CAPTCHA'}. Continue the task from the current page (for example, submit the form again).`
      }
    }
    if (outcome === 'continued') {
      return {
        success: true,
        rejected: fromDone,
        message: secret
          ? `${prefix}the user entered ${what} in the page and pressed Continue. Leave the password / code field alone; continue (for example, click Sign in).`
          : `${prefix}the user completed the check and pressed Continue. Look at the page and continue the task.`
      }
    }
    if (outcome === 'timeout') return { success: false, message: 'Nobody responded within 10 minutes.' }
    return { success: false, message: 'Stopped while waiting for the user.' }
  }

  /**
   * Whether a failed finish is really something the user can do on the page: a CAPTCHA, or a
   * password / code they have not entered yet. Returns the pause to make, or null.
   */
  async _humanBlocks(webContents, summary, goalGivesSecret) {
    if (this.humanTimedOut) return null
    const state = await detectCaptcha(webContents)
    const secret = state?.secret.present && !state.secret.filled && !state.secret.covered &&
      (mentionsSignIn(summary) || !goalGivesSecret(state.secret.kind)) ? state.secret.kind : false
    const captcha = mentionsCaptcha(summary) || Boolean(state?.captcha.present && !state.captcha.solved)
    return captcha || secret ? { secret } : null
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
   * @param {boolean} [opts.waitForCaptcha] - Human-check gate (Auto Navigate and saved tasks): pause with an
   *        in-page prompt whenever the task tab shows an unsolved CAPTCHA or asks for a password / one-time
   *        code the goal did not give, and offer the wait_for_captcha tool. Without it, secrets are refused.
   * @param {string[]} [opts.goalSecrets] - Passwords / codes the user gave a saved task (its sensitive inputs).
   *        Without it, a password written in the goal text counts.
   * @param {{ origin: string, username: string, password: string }[]} [opts.credentials] - Saved sign-ins of a
   *        Teach Mode task. On a page of exactly that origin, LightSail fills the password field itself (and
   *        uses the password when the model types into that field). The password never reaches a prompt,
   *        a tool result or the panel.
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
    // Passwords and codes: the agent types one only when the user gave it. A saved task lists the values
    // (its sensitive inputs, opts.goalSecrets), because its generated goal mentions passwords without
    // giving one; for Auto Navigate it is a password written in the goal itself.
    const goalText = String(opts.goalPrompt || prompt || '')
    const goalSecrets = Array.isArray(opts.goalSecrets) ? opts.goalSecrets.filter(Boolean).map(String) : null
    const goalGivesSecret = kind => goalSecrets
      ? goalSecrets.length > 0
      : (kind === 'code' ? /\b(otp|code|pin)\b/i : /\b(pass ?word|passcode|passwd|pwd|pin)\b/i).test(goalText)
    const goalHasSecret = text => Boolean(text) && (goalSecrets ? goalSecrets.includes(text) : goalText.includes(text))
    // Saved sign-ins: matched to the current page by exact origin, so a password is only ever used on
    // the site it was saved for. Each one is used (filled in or typed) at most MAX_AUTOFILLS times per
    // run: a password the site keeps rejecting then falls back to asking the user.
    const credentials = (Array.isArray(opts.credentials) ? opts.credentials : []).filter(c => c && c.origin && c.password)
    const signInUses = new Map()
    const savedSignInAt = wc => {
      let origin = ''
      try { origin = new URL(wc.getURL()).origin } catch (_) {}
      const saved = credentials.find(c => c.origin === origin)
      return saved && (signInUses.get(origin) || 0) < MAX_AUTOFILLS ? saved : null
    }
    const useSignIn = saved => signInUses.set(saved.origin, (signInUses.get(saved.origin) || 0) + 1)
    // What the gate should pause for before a step (null: nothing the user needs to do here)
    const humanNeed = state => {
      if (!state || state.dismissed || this.humanTimedOut) return null
      const captcha = state.captcha.present && !state.captcha.solved && !state.captcha.covered
      const secret = state.secret.present && !state.secret.filled && !state.secret.covered &&
        !goalGivesSecret(state.secret.kind) ? state.secret.kind : false
      return captcha || secret ? { secret } : null
    }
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
    // Where a prepared Word/Excel file should go: the user's goal decides (no site named = Downloads)
    const goalNamesDestination = DESTINATION_WORDS.test(goalText)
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

        // 0. A saved sign-in for this site: fill in its password (and an empty username field) first, so
        //    the gate below has nothing to ask the user and the model only has to submit the form.
        const saved = savedSignInAt(webContents)
        if (saved) {
          const fill = await fillSignIn(webContents, saved)
          if (fill?.filled) {
            useSignIn(saved)
            this.onStepUpdate({
              step: currentStep,
              key: 'sign-in-' + currentStep,
              label: 'Sign-in',
              tool: 'saved sign-in',
              status: STEP_STATUS.DONE,
              result: `Filled in the saved ${fill.username ? 'username and password' : 'password'} for ${new URL(saved.origin).host}.`,
              timestamp: Date.now()
            })
          }
        }

        // 1. A CAPTCHA, or a password / code the goal did not give: pause until the user has done it
        //    (or presses Continue on the prompt). Anything hidden under a popup waits until the agent
        //    has closed the popup, so the user can see what they are asked to do.
        let human = null
        if (captchaGate) {
          human = await detectCaptcha(webContents)
          const need = humanNeed(human)
          if (need) {
            await this._waitForHuman(webContents, { step: currentStep, explicit: false, secret: need.secret })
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
          describeHumanCheck(human, Boolean(savedSignInAt(webContents))),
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

          // Giving up because of a CAPTCHA or a missing password becomes a pause for the user instead
          // (a few times per run)
          const doneBlocked = captchaGate && toolName === 'done' && toolArgs.success === false &&
            captchaDoneRejections < 3 ? await this._humanBlocks(webContents, toolArgs.summary, goalGivesSecret) : null
          const captchaWait = Boolean(doneBlocked) || (captchaGate && toolName === 'wait_for_captcha')
          // Typing into a password / code field: on a site with a saved sign-in, its password is typed
          // whatever text the model gave; otherwise only the exact value the user wrote in the goal is
          // (masked in the log), and anything else pauses so the user types it themselves.
          const secretKind = ['type_text', 'paste_text'].includes(toolName) ? await executor.secretFieldKind(toolArgs.index) : null
          const savedSignIn = secretKind === 'password' ? savedSignInAt(webContents) : null
          const savedPassword = savedSignIn?.password || ''
          if (savedSignIn) useSignIn(savedSignIn)
          const typedSecret = savedPassword || (secretKind && typeof toolArgs.text === 'string' ? toolArgs.text : '')
          const askForSecret = Boolean(secretKind) && !savedPassword && !(goalGivesSecret(secretKind) && goalHasSecret(typedSecret))
          const displayTool = captchaWait ? 'wait_for_captcha' : askForSecret ? 'sign_in' : toolName
          const displayArgs = doneBlocked ? { reason: toolArgs.summary } : secretKind ? { ...toolArgs, text: SECRET_MASK } : toolArgs

          this.onStepUpdate({
            step: currentStep,
            tool: displayTool,
            args: displayArgs,
            status: STEP_STATUS.EXECUTING,
            timestamp: Date.now()
          })

          // A successful finish while the prepared file sits only in memory (never saved, attached or pasted)
          const undeliveredDone = toolName === 'done' && toolArgs.success !== false && executor.document &&
            !executor.documentSaved && !executor.documentDelivered
          let execArgs = savedPassword ? { ...toolArgs, text: savedPassword } : toolArgs
          let stepNotice = '' // shown in the panel in place of the model-facing result

          let actionResult
          if (captchaWait) {
            actionResult = await this._humanToolResult(webContents, currentStep, {
              reason: displayArgs.reason, fromDone: Boolean(doneBlocked), secret: doneBlocked?.secret || false, tool: displayTool
            })
            if (actionResult.rejected) captchaDoneRejections++
          } else if (askForSecret) {
            actionResult = captchaGate
              ? await this._humanToolResult(webContents, currentStep, { secret: secretKind, tool: displayTool })
              : { success: false, message: 'Passwords and verification codes are entered by the user. Report that sign-in is needed.' }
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
          } else if (undeliveredDone && goalNamesDestination && undeliveredDoneRejections < 2) {
            // The user named a site or recipient for the file: send the model back to deliver it there
            undeliveredDoneRejections++
            actionResult = undeliveredResult(executor.document, goalText)
            stepNotice = `Not finished yet: ${executor.document.name} still has to be delivered. Continuing…`
          } else {
            if (undeliveredDone) {
              // No destination named (or the model was already reminded): the user gets the file in
              // Downloads, which is what save_document would have done
              const saved = await executor.execute('save_document', {})
              const fileName = saved.savedFile?.fileName
              const summary = String(toolArgs.summary || '').trim()
              if (fileName && !summary.includes(fileName)) {
                execArgs = { ...toolArgs, summary: (summary + ' Saved ' + fileName + ' to Downloads.').trim() }
              }
            }
            actionResult = await executor.execute(toolName, execArgs)
          }
          if (typedSecret && !askForSecret) {
            // The user's own password (from the goal or a saved sign-in): keep it out of the log, the
            // panel and later prompts
            for (const key of ['message', 'error']) {
              if (typeof actionResult[key] === 'string') actionResult[key] = actionResult[key].split(typedSecret).join(SECRET_MASK)
            }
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
            result: stepNotice || resultText,
            // A finish sent back for more work is not a failure: show it as the agent reconsidering
            status: stepNotice ? STEP_STATUS.THINKING : (isSuccess ? STEP_STATUS.DONE : STEP_STATUS.ERROR),
            timestamp: Date.now()
          })

          activity.push(currentStep + '. ' + displayTool + ': ' + resultText.slice(0, 250))
          if (toolName === 'done' && !actionResult.rejected) {
            goalReached = actionResult.success
            this.status = goalReached ? AGENT_STATUS.COMPLETED : AGENT_STATUS.ERROR
            finalSummary = execArgs.summary || resultText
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

/**
 * Context lines about a CAPTCHA and password / code fields on the page, for the model (empty when none).
 * savedSignIn: the task has a saved password for this page's site.
 */
function describeHumanCheck(human, savedSignIn = false) {
  if (!human) return ''
  const { captcha, secret } = human
  const lines = []
  if (captcha?.present) {
    if (captcha.solved) {
      lines.push(`Human verification: the ${captcha.label} on this page is solved by the user. Do not touch it; continue the task (for example, submit the form).`)
    } else if (captcha.covered) {
      lines.push(`Human verification: the ${captcha.label} on this page is hidden behind a popup${human.popup?.text ? ` ("${human.popup.text.slice(0, 60)}")` : ''}. Close the popup first; the task then pauses for the user to solve it.`)
    } else if (human.dismissed) {
      lines.push(`Human verification: the user worked on the ${captcha.label} and pressed Continue (LightSail cannot confirm it). If the page still asks for it, call wait_for_captcha.`)
    } else {
      lines.push(`Human verification: the ${captcha.label} on this page is not solved. Call wait_for_captcha before submitting the form it protects; never solve it yourself.`)
    }
  }
  if (secret?.present) {
    const what = secret.kind === 'code' ? 'verification code' : 'password'
    const fromSaved = savedSignIn && secret.kind === 'password'
    if (secret.filled && secret.saved) {
      lines.push(`Sign-in: LightSail filled in the saved password for this site. Leave that field alone; make sure the username or email field is filled in, then submit the form (for example, click Sign in).`)
    } else if (secret.filled) {
      lines.push(`Sign-in: the user has typed the ${what} into this page. Leave that field alone; fill any other fields the goal gives and submit the form (for example, click Sign in).`)
    } else if (secret.covered) {
      lines.push(`Sign-in: this page asks for a ${what} behind a popup. Close the popup first; ${fromSaved ? 'LightSail then fills in the saved password' : 'the user is then asked to enter it'}.`)
    } else if (fromSaved) {
      lines.push(`Sign-in: this page asks for the password of a saved sign-in. Call type_text on that field (with any text): LightSail types the saved password. Never write a password yourself.`)
    } else {
      lines.push(`Sign-in: this page asks for a ${what}. Type it only if the user wrote it in the goal; otherwise type_text on that field asks the user to enter it. Never guess one.`)
    }
  }
  return lines.join('\n')
}

const SECRET_MASK = '••••••'
const MAX_AUTOFILLS = 3 // uses of a saved password per site and run; then the user is asked to sign in

// Goal wording that names a site or recipient for a prepared file. Without any, the user just wants the
// file, so it goes to Downloads. Deliberately broad: a false match only costs the model one reminder.
const DESTINATION_WORDS = /\b(google\s*(docs?|sheets?|drive|slides)|docs\.google|gmail|outlook|onedrive|sharepoint|dropbox|notion|(word|excel)\s+(for\s+the\s+web|online)|office\s*(365|\.com)|microsoft\s+365|e-?mail|mail|send|share|upload|attach|submit|post|publish)/i

/** Tool result that sends a premature done back to deliver the prepared file where the goal asked. */
function undeliveredResult(document, goal) {
  let how
  if (document.kind === 'xlsx' && /google\s*sheets?|sheets\.google/i.test(goal)) {
    how = 'For Google Sheets, navigate to https://docs.google.com/spreadsheets/create, rename it, then call write_cells with the rows (header row first) and trust its verification.'
  } else if (/google\s*docs?|docs\.google/i.test(goal)) {
    how = 'For Google Docs, navigate to https://docs.google.com/document/create, rename the title, click the document editor surface and call paste_content (no text), then verify the text is visible.'
  } else {
    how = 'Use attach_document on the mail or upload control, or click the Word or Excel for the web editor and call paste_content (no text).'
  }
  return {
    success: false,
    rejected: true,
    message: `Not done: ${document.name} is prepared but has not been delivered where the user asked. ${how} If the user only wanted the file, call save_document.`
  }
}

module.exports = { AgentOrchestrator }
