/**
 * Teach Mode coordinator (main process, one instance for the whole app).
 *
 *   IDLE ─start─▶ RECORDING ─finish─▶ ANALYZING ─▶ draft (ready | invalid | error) ─save/discard─▶ IDLE
 *                     └─cancel─▶ IDLE
 *
 * Model/key usage: Controls → AI Settings → Teach Mode chooses OpenAI (default) or Gemini
 * for recording analysis and saved-task runs. Uploaded videos always use Gemini.
 */

const fs = require('fs/promises')
const path = require('path')
const crypto = require('crypto')
const { dialog } = require('electron')
const TabManager = require('../../../TabsManager')
const { RecordingSession } = require('./recordingSession')
const { analyzeRecording, analyzeVideo } = require('./workflowAnalyzer')
const { TEACH_STATE, DRAFT_PHASE, LIMITS, UPLOAD_MIME_TYPES, TASKS_SCREEN_PATH } = require('./teachModeTypes')


class TeachModeService {
  /**
   * @param {Object} deps
   * @param {import('../../settings/aiSettingsService').AISettingsService} deps.aiSettingsService
   * @param {import('./workflowStore').WorkflowStore} deps.workflowStore
   * @param {import('./taskSecretsStore').TaskSecretsStore} deps.taskSecrets
   * @param {() => boolean} deps.isAgentBusy
   */
  constructor({ aiSettingsService, workflowStore, taskSecrets, isAgentBusy }) {
    this.aiSettingsService = aiSettingsService
    this.workflowStore = workflowStore
    this.taskSecrets = taskSecrets
    this.isAgentBusy = isAgentBusy || (() => false)
    /** @type {RecordingSession|null} */
    this.session = null
    this.sessionTabs = null
    this.analyzing = false
    /** Single active draft (shown on the Tasks screen) */
    this.draft = null
  }

  // ── Settings ──────────────────────────────────────────────

  /**
   * Provider, model and key from Controls → AI Settings → Teach Mode.
   * Uploaded videos always use Gemini: OpenAI models do not accept video input.
   */
  async getAnalysisSettings({ video = false } = {}) {
    const settings = await this.aiSettingsService.getTeachExecutionSettings(video ? 'gemini' : undefined)
    if (!settings.apiKey) {
      const label = settings.provider === 'gemini' ? 'Gemini' : 'OpenAI'
      const err = new Error(video
        ? 'Uploaded videos are analyzed with Gemini, because OpenAI models cannot watch video. Add a Gemini API key in Controls → AI Settings.'
        : `Teach Mode uses ${label}, but no ${label} API key is saved. Add one in Controls → AI Settings → Teach Mode.`)
      err.code = 'no_teach_key'
      throw err
    }
    return settings
  }

  // ── State / broadcast ─────────────────────────────────────

  getState(forWebContentsId = null, forTabs = null) {
    const s = this.session
    const state = s ? TEACH_STATE.RECORDING : (this.analyzing ? TEACH_STATE.ANALYZING : TEACH_STATE.IDLE)
    return {
      state,
      sessionId: s && forTabs === this.sessionTabs && forWebContentsId === null ? s.id : undefined,
      startedAt: s?.startedAt || null,
      actionCount: s?.actionCount || 0,
      isThisTab: Boolean(s && forWebContentsId !== null && s.ownsWebContents(forWebContentsId)),
      inThisWindow: Boolean(s && forTabs && forTabs === this.sessionTabs)
    }
  }

  /** Sends to every shell window and every internal (file://) tab. */
  broadcast(channel, dataOrFn) {
    for (const manager of TabManager.instances.values()) {
      const shell = manager.win?.webContents
      if (shell && !shell.isDestroyed()) {
        const data = typeof dataOrFn === 'function' ? dataOrFn({ tabs: manager, webContentsId: null }) : dataOrFn
        shell.send(channel, data)
      }
      for (const tab of manager.tabs.values()) {
        const wc = tab.view?.webContents
        if (!wc || wc.isDestroyed()) continue
        let url = ''
        try { url = wc.getURL() } catch (_) {}
        if (!url.startsWith('file://')) continue
        const data = typeof dataOrFn === 'function' ? dataOrFn({ tabs: manager, webContentsId: wc.id }) : dataOrFn
        wc.send(channel, data)
      }
    }
  }

  /** @param {string} [notice] shown only in the window given by noticeTabs */
  broadcastState(notice, noticeTabs = null) {
    this.broadcast('teach:state', ({ tabs, webContentsId }) => ({
      ...this.getState(webContentsId, tabs),
      ...(notice && (!noticeTabs || noticeTabs === tabs) ? { notice } : {})
    }))
  }

  _setDraft(patch) {
    this.draft = { ...(this.draft || {}), ...patch }
    this.broadcast('teach:draft', this.getDraftForRenderer())
  }

  getDraftForRenderer() {
    if (!this.draft) return null
    const { recording, uploadPath, ...rest } = this.draft
    return rest
  }

  // ── Recording lifecycle ───────────────────────────────────

  /**
   * @param {import('../../../TabsManager')} tabs
   * @param {number} tabId
   */
  start(tabs, tabId) {
    if (this.session) throw new Error('A recording is already in progress.')
    if (this.analyzing) throw new Error('Please wait for the current recording to finish analyzing.')
    if (this.isAgentBusy()) throw new Error('A task is running. Stop it before recording a new one.')
    const tab = tabs?.tabs?.get(tabId)
    if (!tab) throw new Error('Tab not found.')
    if (tab.isGhost) throw new Error('Teach Mode is not available in Ghost Mode.')

    const session = new RecordingSession({
      tabs,
      tabId,
      onChange: () => this.broadcastState(),
      onAutoStop: (reason) => this._autoStop(session, reason)
    })
    this.session = session
    this.sessionTabs = tabs
    session.start()
    session.onWindowClosed = () => { if (this.session === session) this.cancel() }
    tabs.win.once('closed', session.onWindowClosed)
    this.broadcastState()
    return { ok: true }
  }

  async _autoStop(session, reason) {
    if (this.session !== session) return
    if (this.sessionTabs.win.isDestroyed()) return this.cancel(reason)
    await this.finish(reason)
  }

  receiveAudio({ id, clips, error } = {}) {
    const session = this.session
    if (session?.id !== id || !session?.resolveAudio) return
    let size = 0
    const audio = []
    for (const clip of Array.isArray(clips) ? clips : []) {
      if (!['mic', 'device'].includes(clip?.source) || !(clip.bytes instanceof Uint8Array)) continue
      size += clip.bytes.byteLength
      if (size > 8 * 1024 * 1024) {
        error = 'The audio recording exceeded the capture limit.'
        break
      }
      audio.push({ source: clip.source, offset: Number(clip.offset) || 0, bytes: Buffer.from(clip.bytes) })
    }
    session.resolveAudio({ audio, error })
  }

  collectAudio(session, shell) {
    return new Promise(resolve => {
      const timer = setTimeout(() => session.resolveAudio({ audio: [], error: 'Audio capture did not respond.' }), 5000)
      session.resolveAudio = result => {
        clearTimeout(timer)
        session.resolveAudio = null
        resolve(result)
      }
      try { shell.send('teach:audio-flush', session.id) }
      catch (_) { session.resolveAudio({ audio: [], error: 'The recording window closed.' }) }
    })
  }

  cancel(notice) {
    if (!this.session) return { ok: true }
    const tabs = this.sessionTabs
    tabs.win.off('closed', this.session.onWindowClosed)
    this.session.resolveAudio?.({ audio: [] })
    this.session.discard()
    this.session = null
    this.sessionTabs = null
    this.broadcastState(notice || 'Recording discarded.', tabs)
    return { ok: true }
  }

  async finish(notice) {
    const session = this.session
    if (!session) return { ok: false, error: 'No recording in progress.' }
    const tabs = this.sessionTabs
    if (session.finishing) return { ok: true }
    session.finishing = true
    const [recording, captured] = await Promise.all([session.stop(), this.collectAudio(session, tabs.win.webContents)])
    if (this.session !== session) return { ok: false, error: 'Recording discarded.' }
    tabs.win.off('closed', session.onWindowClosed)
    recording.audio = captured.audio
    this.session = null
    this.sessionTabs = null
    this.analyzing = true
    this.broadcastState(captured.error || notice, tabs)

    this._setDraftFresh({
      source: 'recording',
      phase: DRAFT_PHASE.ANALYZING,
      actionCount: recording.actions.filter(a => a.type !== 'scroll').length,
      recording
    })
    this._openTasksScreen(tabs)
    this._runAnalysis()
    return { ok: true }
  }

  handleRecorderEvent(senderId, payload) {
    const s = this.session
    if (!s || !payload || payload.sessionId !== s.id || !s.ownsWebContents(senderId)) return
    s.addRecorderEvent(payload)
  }

  /** Called by a freshly loaded tab preload to learn whether it should record. */
  recorderHello(senderId) {
    const s = this.session
    if (s && s.ownsWebContents(senderId)) return { sessionId: s.id }
    return { sessionId: null }
  }

  isRecordingWebContents(webContentsId) {
    return Boolean(this.session && this.session.ownsWebContents(webContentsId))
  }

  // ── Analysis ──────────────────────────────────────────────

  _setDraftFresh(fields) {
    this.draft = { draftId: crypto.randomUUID(), createdAt: Date.now(), ...fields }
    this.broadcast('teach:draft', this.getDraftForRenderer())
  }

  async _runAnalysis() {
    const draft = this.draft
    if (!draft) return
    const draftId = draft.draftId
    const stillCurrent = () => this.draft && this.draft.draftId === draftId
    this.analyzing = true
    this.broadcastState()

    const onRetry = ({ waitMs }) => {
      if (stillCurrent()) this._setDraft({ retryNote: `Rate limit hit — retrying in ${Math.round(waitMs / 1000)}s…` })
    }

    try {
      const settings = await this.getAnalysisSettings({ video: draft.source === 'upload' })
      let result
      if (draft.source === 'upload') {
        const buffer = await fs.readFile(draft.uploadPath)
        result = await analyzeVideo({
          buffer,
          mimeType: draft.mimeType,
          settings,
          onRetry,
          onPhase: (phase) => { if (stillCurrent()) this._setDraft({ phase, retryNote: null }) }
        })
      } else {
        const r = draft.recording
        result = await analyzeRecording({ ...r, settings, onRetry })
      }
      if (!stillCurrent()) return
      if (result.valid) {
        this._setDraft({ phase: DRAFT_PHASE.READY, workflow: result.workflow, thumbnail: result.thumbnail || draft.thumbnail, reason: null, error: null, retryNote: null })
      } else {
        this._setDraft({ phase: DRAFT_PHASE.INVALID, reason: result.reason, thumbnail: result.thumbnail || draft.thumbnail, error: null, retryNote: null })
      }
    } catch (err) {
      console.error('[TeachMode] analysis failed:', err)
      if (stillCurrent()) {
        this._setDraft({ phase: DRAFT_PHASE.ERROR, error: err.message, errorCode: err.code || (err.daily ? 'quota' : null), retryNote: null })
      }
    } finally {
      this.analyzing = false
      this.broadcastState()
    }
  }

  retryDraft(draftId) {
    if (!this.draft || this.draft.draftId !== draftId) throw new Error('This draft is no longer available.')
    if (this.analyzing) throw new Error('Analysis is already running.')
    this._setDraft({ phase: this.draft.source === 'upload' ? DRAFT_PHASE.UPLOADING : DRAFT_PHASE.ANALYZING, error: null, errorCode: null, reason: null })
    this._runAnalysis()
    return { ok: true }
  }

  discardDraft(draftId) {
    if (this.draft && (!draftId || this.draft.draftId === draftId)) {
      this.draft = null
      this.broadcast('teach:draft', null)
    }
    return { ok: true }
  }

  /**
   * Saves the ready draft as a workflow. Passwords typed while teaching go to the OS keychain for the
   * sign-ins the user kept (signIns[].remember, default true); workflows.json gets only origin + username.
   * @param {{ draftId: string, name: string, description?: string, parameters?: Object[], removedStepIds?: string[], signIns?: { origin: string, remember: boolean }[] }} payload
   * @returns {Promise<{ workflow: Object, notice?: string }>}
   */
  async saveDraft(payload = {}) {
    const draft = this.draft
    if (!draft || draft.draftId !== payload.draftId || draft.phase !== DRAFT_PHASE.READY || !draft.workflow) {
      throw new Error('There is no analyzed task to save.')
    }
    const dropped = new Set((Array.isArray(payload.signIns) ? payload.signIns : []).filter(s => s && s.remember === false).map(s => s.origin))
    const captured = (draft.recording?.signIns || []).filter(s => s.password && !dropped.has(s.origin))
    const removed = new Set(Array.isArray(payload.removedStepIds) ? payload.removedStepIds : [])
    const edits = new Map((Array.isArray(payload.parameters) ? payload.parameters : []).map(p => [p.key, p]))
    const base = draft.workflow
    const parameters = base.parameters.map(p => {
      const e = edits.get(p.key) || {}
      return {
        ...p,
        label: e.label !== undefined ? e.label : p.label,
        defaultValue: p.sensitive ? '' : (e.defaultValue !== undefined ? e.defaultValue : p.defaultValue)
      }
    })
    const steps = base.steps.filter(s => !removed.has(s.id))

    let workflow = this.workflowStore.create({
      ...base,
      name: payload.name,
      description: payload.description !== undefined ? payload.description : base.description,
      parameters,
      steps,
      signIns: captured.map(({ origin, username }) => ({ origin, username }))
    })
    this.draft = null // also drops the captured passwords held in draft.recording
    this.broadcast('teach:draft', null)

    let notice
    const failed = new Set()
    for (const s of captured) {
      try {
        await this.taskSecrets.savePassword(workflow.id, s.origin, s.password)
      } catch (err) {
        console.error('[TeachMode] could not save a sign-in password:', err)
        failed.add(s.origin)
      }
    }
    if (failed.size) {
      workflow = this.workflowStore.filterSignIns(workflow.id, s => !failed.has(s.origin))
      notice = 'The password could not be saved to the system keychain. The task will ask you to sign in.'
    }
    this.broadcast('workflows:changed', { id: workflow.id })
    return { workflow, notice }
  }

  /** "Teach again": drop the draft and start a fresh recording in a new home tab. */
  teachAgain(tabs, draftId) {
    this.discardDraft(draftId)
    const tabId = tabs.createTab()
    return this.start(tabs, tabId)
  }

  // ── Upload ────────────────────────────────────────────────

  async upload(win, tabs) {
    if (this.session) throw new Error('Finish or cancel the current recording first.')
    if (this.analyzing) throw new Error('Please wait for the current analysis to finish.')

    const result = await dialog.showOpenDialog(win, {
      title: 'Upload a screen recording of your task',
      properties: ['openFile'],
      filters: [{ name: 'Videos', extensions: Object.keys(UPLOAD_MIME_TYPES).map(e => e.slice(1)) }]
    })
    if (result.canceled || !result.filePaths?.[0]) return { ok: false, canceled: true }

    const filePath = result.filePaths[0]
    const mimeType = UPLOAD_MIME_TYPES[path.extname(filePath).toLowerCase()]
    if (!mimeType) throw new Error('Unsupported file type. Use an MP4, WebM or MOV video.')
    const stat = await fs.stat(filePath)
    if (stat.size > LIMITS.MAX_UPLOAD_BYTES) {
      throw new Error(`This video is too large (${Math.round(stat.size / 1048576)} MB). The limit is ${LIMITS.MAX_UPLOAD_BYTES / 1048576} MB.`)
    }

    this._setDraftFresh({
      source: 'upload',
      phase: DRAFT_PHASE.UPLOADING,
      fileName: path.basename(filePath),
      uploadPath: filePath,
      mimeType
    })
    this._openTasksScreen(tabs)
    this._runAnalysis()
    return { ok: true }
  }

  _openTasksScreen(tabs) {
    try {
      tabs?.createTab(TASKS_SCREEN_PATH)
    } catch (err) {
      console.error('[TeachMode] Could not open Tasks screen:', err)
    }
  }
}

module.exports = { TeachModeService }
