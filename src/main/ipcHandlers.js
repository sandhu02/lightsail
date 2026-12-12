const { ipcMain, BrowserWindow, session, shell } = require('electron')
const { buildDocx, buildXlsx, saveToDownloads, isGeneratedFile, setDownloadRecorder } = require('./ai/features/documents/officeDocuments')
const { AISettingsService } = require('./ai/settings/aiSettingsService')
const { AskAiService } = require('./ai/features/ask_ai/askAiService')
const { AutoNavService } = require('./ai/features/auto_nav/autoNavService')
const { TeachModeService } = require('./ai/features/teach_mode/teachModeService')
const { WorkflowStore } = require('./ai/features/teach_mode/workflowStore')
const { TaskSecretsStore } = require('./ai/features/teach_mode/taskSecretsStore')
const { resolveParamValues } = require('./ai/features/teach_mode/workflowRunner')
const { HistorySearchService } = require('./ai/features/history_search/historySearchService')
const { pathToFileURL } = require('node:url')
const path = require('node:path')
const SHELL_URL = pathToFileURL(path.join(__dirname, '../renderer/index.html')).href
const { AUTH_URL, AUTH_SERVER_URL, TUNNEL_HEADERS } = require('../config/url')

// Helper to extract text from Gemini Interactions API or generateContent response
function extractTextFromInteraction(data) {
  if (!data) return ''

  // 1. Direct string
  if (typeof data === 'string') return data.trim()

  // 2. Direct output_text or text property (SDKs or flattened responses)
  if (typeof data.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim()
  }
  if (typeof data.text === 'string' && data.text.trim()) {
    return data.text.trim()
  }

  // 3. Steps array (standard Interactions API REST response)
  // Structure: { steps: [ { type: "model_output", content: [ { type: "text", text: "..." } ] } ] }
  if (Array.isArray(data.steps) && data.steps.length > 0) {
    const parts = []
    for (const step of data.steps) {
      if (!step) continue

      // step.content may be an array, object, or string
      if (Array.isArray(step.content)) {
        for (const item of step.content) {
          if (!item) continue
          if (typeof item === 'string') {
            parts.push(item)
          } else if (typeof item.text === 'string') {
            parts.push(item.text)
          } else if (item.audioTranscription?.text) {
            parts.push(item.audioTranscription.text)
          } else if (item.audio_transcription?.text) {
            parts.push(item.audio_transcription.text)
          } else if (item.transcript) {
            parts.push(item.transcript)
          }
        }
      } else if (typeof step.content === 'string') {
        parts.push(step.content)
      } else if (step.content?.text) {
        parts.push(step.content.text)
      }

      // Direct properties on step
      if (typeof step.text === 'string') {
        parts.push(step.text)
      } else if (step.audioTranscription?.text) {
        parts.push(step.audioTranscription.text)
      } else if (step.audio_transcription?.text) {
        parts.push(step.audio_transcription.text)
      } else if (step.model_output?.text) {
        parts.push(step.model_output.text)
      } else if (Array.isArray(step.model_output?.content)) {
        for (const c of step.model_output.content) {
          if (c?.text) parts.push(c.text)
          if (c?.audioTranscription?.text) parts.push(c.audioTranscription.text)
        }
      }
    }
    const joined = parts.join(' ').trim()
    if (joined) return joined
  }

  // 4. Outputs array
  if (Array.isArray(data.outputs) && data.outputs.length > 0) {
    const parts = []
    for (const out of data.outputs) {
      if (typeof out === 'string') {
        parts.push(out)
      } else if (typeof out?.text === 'string') {
        parts.push(out.text)
      } else if (out?.audioTranscription?.text) {
        parts.push(out.audioTranscription.text)
      } else if (out?.audio_transcription?.text) {
        parts.push(out.audio_transcription.text)
      }
    }
    const joined = parts.join(' ').trim()
    if (joined) return joined
  }

  // 5. Candidates array (generateContent response)
  if (Array.isArray(data.candidates) && data.candidates.length > 0) {
    const candidate = data.candidates[0]
    const parts = candidate?.content?.parts || []
    const texts = parts.map(p => p.text || p.audioTranscription?.text || '').filter(Boolean)
    if (texts.length > 0) return texts.join('\n').trim()
  }

  // 6. Deep search fallback: recursively find any 'text' or 'transcript' fields
  const collected = []
  function deepSearch(obj, depth = 0) {
    if (!obj || typeof obj !== 'object' || depth > 6) return
    for (const [key, val] of Object.entries(obj)) {
      if ((key === 'text' || key === 'transcript') && typeof val === 'string' && val.trim()) {
        collected.push(val.trim())
      } else if (typeof val === 'object' && val !== null) {
        deepSearch(val, depth + 1)
      }
    }
  }
  deepSearch(data)
  if (collected.length > 0) {
    return collected.join(' ').trim()
  }

  return ''
}

const TabManager = require('./TabsManager')

function getTabs(event, fallbackTabs) {
  if (event?.sender) {
    const manager = TabManager.forWebContents(event.sender)
    if (manager) return manager
  }
  return fallbackTabs || TabManager.instances.values().next().value || null
}

function registerIpcHandlers(defaultTabs, downloads, { history, bookmarks, pageIndex } = {}) {
  const aiSettingsService = new AISettingsService()

  // Agent / Teach Mode shared state
  let activeAutoNavService = null
  const isAgentBusy = () => Boolean(activeAutoNavService?.isRunning)
  const workflowStore = new WorkflowStore()
  const taskSecrets = new TaskSecretsStore()
  const teachModeService = new TeachModeService({ aiSettingsService, workflowStore, taskSecrets, isAgentBusy })

  ipcMain.on('tab:create', (event, url) => getTabs(event, defaultTabs)?.createTab(url))
  ipcMain.on('tab:switch', (event, id) => getTabs(event, defaultTabs)?.switchTab(id))
  ipcMain.on('tab:close', (event, id) => getTabs(event, defaultTabs)?.closeTab(id))
  
  ipcMain.on('tab:navigate', (event, { id, url }) => {
    getTabs(event, defaultTabs)?.navigateTab(id, url)
  })

  ipcMain.handle('tab:get-ghost-state', (event) => {
    const tabs = getTabs(event, defaultTabs)
    const tab = tabs?.getTabByWebContentsId(event.sender.id)
    return {
      isGhost: Boolean(tab?.isGhost),
      tabId: tab?.id || null
    }
  })

  ipcMain.handle('tab:toggle-ghost-mode', (event) => {
    const tabs = getTabs(event, defaultTabs)
    const tab = tabs?.getTabByWebContentsId(event.sender.id)
    if (!tab) return { isGhost: false }
    // Ghost Mode can't be switched while this tab is being recorded by Teach Mode
    if (teachModeService.isRecordingWebContents(event.sender.id)) {
      return { isGhost: Boolean(tab.isGhost), tabId: tab.id, error: 'Stop Teach Mode recording first.' }
    }
    const newGhost = !tab.isGhost
    tabs.setTabGhostMode(tab.id, newGhost)
    return { isGhost: newGhost, tabId: tab.id }
  })

  ipcMain.on('tab:navigate-ghost', (event, url) => {
    const tabs = getTabs(event, defaultTabs)
    const tab = tabs?.getTabByWebContentsId(event.sender.id)
    if (tab) {
      tabs.navigateTab(tab.id, url)
    }
  })

  ipcMain.handle('wallpaper:get', (event) => {
    const tabs = getTabs(event, defaultTabs)
    return tabs?.cachedWallpaper || null
  })
  ipcMain.on('wallpaper:sync', (event, wp) => {
    if (wp && typeof wp === 'string') {
      for (const t of TabManager.instances.values()) {
        t.cachedWallpaper = wp
      }
    }
  })

  ipcMain.on('tab:back', (event, id) => getTabs(event, defaultTabs)?.goBack(id))
  ipcMain.on('tab:forward', (event, id) => getTabs(event, defaultTabs)?.goForward(id))
  
  ipcMain.on('tab:reload', (event, id) => getTabs(event, defaultTabs)?.tabs.get(id)?.view.webContents.reload())
  ipcMain.on('layout:update', (event, layout) => getTabs(event, defaultTabs)?.updateLayout(layout))

  // Shell theme → native window-controls overlay colours (Windows/Linux; no-op on macOS)
  const CSS_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i
  ipcMain.on('window:titlebar-colors', (event, colors = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    // Only the shell document may restyle its window — never a tab's page
    if (!win || win.webContents !== event.sender || typeof win.setTitleBarOverlay !== 'function') return
    const color = String(colors.color || '').trim()
    const symbolColor = String(colors.symbolColor || '').trim()
    if (!CSS_COLOR.test(color) || !CSS_COLOR.test(symbolColor)) return
    try {
      win.setTitleBarOverlay({ color, symbolColor })
      win.setBackgroundColor(color)
    } catch (_) { /* overlay not enabled on this platform */ }
  })

  const askAiServiceMap = new WeakMap()
  let defaultAskAiService = null

  function getAskAiService(tabs) {
    if (!tabs) {
      if (!defaultAskAiService) {
        defaultAskAiService = new AskAiService(tabs, aiSettingsService)
      }
      return defaultAskAiService
    }
    if (!askAiServiceMap.has(tabs)) {
      askAiServiceMap.set(tabs, new AskAiService(tabs, aiSettingsService))
    }
    const service = askAiServiceMap.get(tabs)
    service.tabs = tabs
    return service
  }

  ipcMain.handle('ai:ask', async (event, prompt, uid) => {
    const tabs = getTabs(event, defaultTabs)
    const askAiService = getAskAiService(tabs)
    return askAiService.ask(prompt, uid)
  })

  ipcMain.handle('ai:ask:reset', (event) => {
    const tabs = getTabs(event, defaultTabs)
    const askAiService = getAskAiService(tabs)
    askAiService.resetSession()
    return { ok: true }
  })

  // Word / Excel export (Ask AI answers). Shell window only; files land in Downloads.
  setDownloadRecorder(info => downloads?.recordGeneratedFile?.(info))
  const isShellSender = event => {
    try {
      return event.sender.getURL() === SHELL_URL && event.senderFrame === event.sender.mainFrame
    } catch (_) {
      return false
    }
  }
  ipcMain.handle('ai:document:save', async (event, { format, title, content } = {}) => {
    if (!isShellSender(event)) throw new Error('Not allowed.')
    const build = { docx: buildDocx, xlsx: buildXlsx }[format]
    if (!build) throw new Error('Choose Word (docx) or Excel (xlsx).')
    const { fileName, savePath } = await saveToDownloads(build(title, content))
    return { fileName, savePath }
  })
  ipcMain.handle('ai:document:open', async (event, savePath) => {
    if (!isShellSender(event) || !isGeneratedFile(savePath)) throw new Error('Not allowed.')
    const error = await shell.openPath(savePath)
    if (error) throw new Error(error)
    return { ok: true }
  })
  ipcMain.handle('ai:document:show', (event, savePath) => {
    if (!isShellSender(event) || !isGeneratedFile(savePath)) throw new Error('Not allowed.')
    shell.showItemInFolder(savePath)
    return { ok: true }
  })

  ipcMain.handle('ai:settings:get', () => aiSettingsService.getSettingsForRenderer())
  ipcMain.handle('ai:settings:update', (_, settings) => aiSettingsService.updateSettings(settings))
  ipcMain.handle('ai:key:set', (_, { provider, apiKey }) => aiSettingsService.setApiKey(provider, apiKey))
  ipcMain.handle('ai:key:clear', (_, provider) => aiSettingsService.clearApiKey(provider))
  ipcMain.handle('ai:voice-settings:update', (_, settings) => aiSettingsService.updateVoiceSettings(settings))
  ipcMain.handle('ai:voice-key:set', (_, { provider, apiKey }) => aiSettingsService.setVoiceApiKey(provider, apiKey))
  ipcMain.handle('ai:voice-key:clear', (_, provider) => aiSettingsService.clearVoiceApiKey(provider))
  ipcMain.handle('ai:teach-settings:update', (_, settings) => aiSettingsService.updateTeachSettings(settings))

  // Agent handlers
  ipcMain.handle('agent:start', async (event, { prompt }) => {
    if (isAgentBusy()) throw new Error('An agent or task is already running. Stop it first.')
    if (teachModeService.session) throw new Error('Finish or cancel the Teach Mode recording first.')
    const tabs = getTabs(event, defaultTabs)
    const win = tabs?.win || BrowserWindow.fromWebContents(event.sender)
    activeAutoNavService = new AutoNavService(tabs, aiSettingsService, win)
    return activeAutoNavService.start(prompt)
  })
  ipcMain.on('agent:stop', () => activeAutoNavService?.stop())

  registerTeachModeHandlers({
    defaultTabs,
    aiSettingsService,
    teachModeService,
    workflowStore,
    taskSecrets,
    isAgentBusy,
    getActiveAutoNav: () => activeAutoNavService,
    setActiveAutoNav: (svc) => { activeAutoNavService = svc }
  })

  // Voice transcription (independent of Auto-Navigation and Ask AI)
  // Supports:
  // 1. OpenAI (gpt-transcribe by default)
  // 2. Google Gemini (Files API + gemini-3.5-transcribe, fallback to generateContent)
  ipcMain.handle('voice:transcribe', async (_, { audioData, mimeType }) => {
    try {
      const voiceSettings = await aiSettingsService.getVoiceExecutionSettings()
      const provider = voiceSettings.provider || 'gemini'
      const model = voiceSettings.model
      const apiKey = voiceSettings.apiKey

      if (!apiKey) {
        const providerName = provider === 'openai' ? 'OpenAI' : 'Gemini'
        return { error: `No ${providerName} API key set for voice transcription. Go to Controls > AI Settings.` }
      }

      const audioBuffer = Buffer.from(audioData)
      if (!audioBuffer || audioBuffer.length === 0) {
        return { text: '' }
      }

      const rawMime = mimeType || 'audio/webm'
      const cleanMime = rawMime.split(';')[0].trim() || 'audio/webm'
      console.log(`[voice:transcribe] Processing audio via ${provider}: ${audioBuffer.length} bytes, mime: ${cleanMime}`)

      // ── Provider: OpenAI Whisper ──
      if (provider === 'openai') {
        const ext = cleanMime.includes('wav') ? 'wav' : cleanMime.includes('ogg') ? 'ogg' : cleanMime.includes('mp4') ? 'mp4' : 'webm'
        const blob = new Blob([audioBuffer], { type: cleanMime })
        const formData = new FormData()
        formData.append('file', blob, `voice_recording.${ext}`)
        formData.append('model', model || 'gpt-transcribe')

        console.log(`[voice:transcribe] Calling OpenAI transcription with model: ${model || 'gpt-transcribe'}`)
        const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`
          },
          body: formData
        })

        if (!response.ok) {
          const errText = await response.text()
          console.warn(`[voice:transcribe] OpenAI Whisper error (${response.status}):`, errText)
          let errMsg = `OpenAI Whisper transcription failed (${response.status})`
          try {
            const errJson = JSON.parse(errText)
            if (errJson.error?.message) errMsg = errJson.error.message
          } catch (_) {}
          return { error: errMsg }
        }

        const data = await response.json()
        const text = (data.text || '').trim()
        console.log('[voice:transcribe] OpenAI Whisper result:', text)
        return { text }
      }

      // ── Provider: Google Gemini ──
      let text = ''
      let fileUri = null
      let fileName = null

      // Step 1: Upload audio to Files API & run gemini-3.5-transcribe
      try {
        const boundary = `lightsail_audio_${Date.now()}`
        const metadataJson = JSON.stringify({ file: { displayName: 'voice_recording' } })

        const uploadBody = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${metadataJson}\r\n`),
          Buffer.from(`--${boundary}\r\nContent-Type: ${cleanMime}\r\n\r\n`),
          audioBuffer,
          Buffer.from(`\r\n--${boundary}--`)
        ])

        const uploadRes = await fetch(
          `https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=multipart&key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
            body: uploadBody
          }
        )

        if (uploadRes.ok) {
          const uploadData = await uploadRes.json()
          fileUri = uploadData.file?.uri
          fileName = uploadData.file?.name

          // Wait if file is in PROCESSING state
          let fileState = uploadData.file?.state
          let attempts = 0
          while (fileState === 'PROCESSING' && attempts < 10) {
            console.log(`[voice:transcribe] File ${fileName} is PROCESSING, waiting 500ms...`)
            await new Promise(resolve => setTimeout(resolve, 500))
            try {
              const checkRes = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`
              )
              if (checkRes.ok) {
                const checkData = await checkRes.json()
                fileState = checkData.state
                if (fileState === 'ACTIVE') break
              }
            } catch (_) {}
            attempts++
          }

          if (fileUri) {
            const interactionRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/interactions?key=${encodeURIComponent(apiKey)}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  model: 'gemini-3.5-transcribe',
                  input: [
                    {
                      type: 'audio',
                      uri: fileUri,
                      mime_type: cleanMime
                    }
                  ],
                  generation_config: {
                    transcription_config: {
                      mode: 'smart'
                    }
                  }
                })
              }
            )

            if (interactionRes.ok) {
              const interactionData = await interactionRes.json()
              text = extractTextFromInteraction(interactionData)
              console.log('[voice:transcribe] gemini-3.5-transcribe parsed text:', text)
            } else {
              const errText = await interactionRes.text()
              console.warn(`[voice:transcribe] Interactions API failed (${interactionRes.status}):`, errText)
            }
          }
        } else {
          const errText = await uploadRes.text()
          console.warn(`[voice:transcribe] Files API upload failed (${uploadRes.status}):`, errText)
        }
      } catch (err) {
        console.warn('[voice:transcribe] Interactions flow error:', err.message)
      } finally {
        if (fileName) {
          fetch(
            `https://generativelanguage.googleapis.com/v1beta/${fileName}?key=${encodeURIComponent(apiKey)}`,
            { method: 'DELETE' }
          ).catch(() => {})
        }
      }

      // Step 2: Fallback to generateContent with inline audio
      if (!text) {
        console.log('[voice:transcribe] Primary transcribe returned empty; falling back to generateContent with inline audio...')
        const base64Audio = audioBuffer.toString('base64')
        const candidateModels = [
          model || 'gemini-2.5-flash',
          'gemini-2.5-flash',
          'gemini-1.5-flash'
        ]
        const uniqueModels = [...new Set(candidateModels.filter(Boolean))]

        for (const mod of uniqueModels) {
          try {
            const normModel = mod.startsWith('gemini-') ? mod : `gemini-${mod}`
            const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(normModel)}:generateContent?key=${encodeURIComponent(apiKey)}`
            const response = await fetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{
                  role: 'user',
                  parts: [
                    {
                      inline_data: {
                        mime_type: cleanMime,
                        data: base64Audio
                      }
                    },
                    {
                      text: 'Transcribe the spoken speech in this audio accurately. Output ONLY the transcription text, nothing else. Do not add quotes, introductory text, explanations, or labels. If the audio contains only silence or inaudible noise, output nothing.'
                    }
                  ]
                }]
              })
            })

            if (response.ok) {
              const data = await response.json()
              const candidateText = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('\n').trim() || ''
              if (candidateText) {
                text = candidateText
                console.log(`[voice:transcribe] generateContent (${normModel}) result:`, text)
                break
              }
            } else {
              console.warn(`[voice:transcribe] generateContent (${normModel}) error (${response.status}):`, await response.text())
            }
          } catch (modelErr) {
            console.warn(`[voice:transcribe] generateContent (${mod}) exception:`, modelErr.message)
          }
        }
      }

      console.log('[voice:transcribe] Final transcript result:', text)
      return { text }

    } catch (err) {
      console.error('[voice:transcribe] error:', err)
      return { error: err.message }
    }
  })


  registerHistoryAndBookmarkHandlers({ defaultTabs, downloads, history, bookmarks, aiSettingsService, pageIndex })

  // Download handlers
  ipcMain.handle('downloads:getHistory', () => downloads.getHistory())
  ipcMain.handle('downloads:getActive', () => downloads.getActiveDownloads())
  ipcMain.handle('downloads:status', () => downloads.getIndicatorState())
  ipcMain.handle('downloads:clearHistory', () => {
    downloads.clearHistory()
    pageIndex?.clear(['download'])
  })
  ipcMain.on('downloads:showFile', (_, filePath) => downloads.showFileInFolder(filePath))
  ipcMain.on('downloads:pause', (_, downloadId) => downloads.pauseDownload(downloadId))
  ipcMain.on('downloads:resume', (_, downloadId) => downloads.resumeDownload(downloadId))
  ipcMain.on('downloads:cancel', (_, downloadId) => downloads.cancelDownload(downloadId))



  ipcMain.on('auth:start', (event) => {
    const authWindow = new BrowserWindow({
      width: 800,
      height: 600,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    })

    // Every request to the auth server (the first load and Google's redirect
    // back to /auth/callback) skips the dev-tunnel warning page. Only one
    // onBeforeSendHeaders listener exists per session; re-registering replaces it.
    authWindow.webContents.session.webRequest.onBeforeSendHeaders(
      { urls: [`${new URL(AUTH_SERVER_URL).origin}/*`] },
      (details, callback) => callback({ requestHeaders: { ...details.requestHeaders, ...TUNNEL_HEADERS } })
    )

    authWindow.loadURL(AUTH_URL)

    authWindow.once('ready-to-show', () => {
      authWindow.show()
    })

    authWindow.webContents.on('dom-ready', async () => {
      try {
        const content = await authWindow.webContents.executeJavaScript('document.body.textContent')
        if (content.trim().startsWith('{')) {
          const data = JSON.parse(content)
          if (data.message === 'User authenticated successfully') {
            event.sender.send('auth:success', data)
            authWindow.close()
          } else {
            event.sender.send('auth:error', data.message || 'Authentication failed')
            authWindow.close()
          }
        }
      } catch (e) {
        // Ignore if not JSON yet
      }
    })

    authWindow.on('closed', () => {
      // If not handled, perhaps send error
    })
  })
}

// ── Teach Mode + saved tasks (workflows) ─────────────────────────────────────
// Analysis uses the Gemini key (TeachModeService); running a task uses the
// OpenAI key (AutoNavService.startWorkflow).

function isInternalSender(event) {
  try {
    return String(event.sender.getURL() || '').startsWith('file://')
  } catch (_) {
    return false
  }
}

/** Wraps an invoke handler: internal pages only, errors returned as { ok:false, error }. */
function internalHandler(fn) {
  return async (event, ...args) => {
    if (!isInternalSender(event)) return { ok: false, error: 'Not allowed.' }
    try {
      return await fn(event, ...args)
    } catch (err) {
      return { ok: false, error: err?.message || String(err), code: err?.code }
    }
  }
}

// ── History + bookmarks (internal pages and the shell only) ──────────────────

function registerHistoryAndBookmarkHandlers({ defaultTabs, downloads, history, bookmarks, aiSettingsService, pageIndex }) {
  const historySearch = new HistorySearchService(aiSettingsService, pageIndex)

  ipcMain.handle('history:list', internalHandler((_, opts = {}) => ({
    ok: true,
    items: history.list({ type: opts.type, limit: Number(opts.limit) || 500, before: Number(opts.before) || null })
  })))
  ipcMain.handle('history:delete', internalHandler((_, id) => history.remove(String(id))))
  ipcMain.handle('history:clear', internalHandler(async () => {
    const result = history.clear()
    await pageIndex?.clear(['page', 'search'])   // saved page text goes with the history
    return result
  }))
  ipcMain.handle('history:smart-search', internalHandler((_, query) =>
    historySearch.search(query, { history: history.all(), downloads: downloads.getHistory() })))
  // Local page index (page text + embeddings) behind Smart History
  ipcMain.handle('history:index-status', internalHandler(async () => ({
    ok: true,
    ...(pageIndex ? await pageIndex.status() : { available: false, capturePageContent: false })
  })))
  ipcMain.handle('history:index-settings', internalHandler(async (_, settings = {}) => {
    if (!pageIndex) return { ok: false, error: 'The page index is not available.' }
    if (typeof settings.capturePageContent === 'boolean') {
      return { ok: true, ...(await pageIndex.setCapturePageContent(settings.capturePageContent)) }
    }
    return { ok: true, ...(await pageIndex.status()) }
  }))
  // Kept for older callers: the Controls page used to read this
  ipcMain.handle('main:browsingHistory', internalHandler(() => history.list({ type: 'all', limit: 500 })))

  ipcMain.handle('bookmarks:list', internalHandler(() => ({ ok: true, items: bookmarks.list() })))
  ipcMain.handle('bookmarks:add', internalHandler((_, data = {}) => bookmarks.add(data)))
  ipcMain.handle('bookmarks:remove', internalHandler((_, id) => bookmarks.remove(String(id))))
  ipcMain.handle('bookmarks:update', internalHandler((_, { id, ...changes } = {}) => bookmarks.update(String(id), changes)))
  // Shell star button: bookmark / un-bookmark the active tab of the sender's window
  ipcMain.handle('bookmarks:toggle-active', internalHandler((event) => {
    const info = getTabs(event, defaultTabs)?.getActiveTabInfo()
    if (!info || !/^https?:\/\//i.test(info.url)) return { ok: false, error: 'This page can’t be bookmarked.' }
    return bookmarks.toggle(info)
  }))
}

function mapRunStatus(result) {
  if (!result) return 'error'
  if (result.status === 'completed') return result.goalReached === false ? 'error' : 'completed'
  if (result.status === 'stopped') return 'stopped'
  return 'error'
}

function registerTeachModeHandlers({ defaultTabs, aiSettingsService, teachModeService, workflowStore, taskSecrets, isAgentBusy, getActiveAutoNav, setActiveAutoNav }) {
  const tabsFor = (event) => getTabs(event, defaultTabs)
  const winFor = (event) => tabsFor(event)?.win || BrowserWindow.fromWebContents(event.sender)

  session.defaultSession.setDisplayMediaRequestHandler((request, grant) => {
    const shell = teachModeService.sessionTabs?.win.webContents
    if (process.platform === 'win32' && shell && !shell.isDestroyed() && request.frame === shell.mainFrame &&
        shell.getURL() === SHELL_URL && request.audioRequested && request.userGesture && teachModeService.session && !teachModeService.session.finishing) {
      // getDisplayMedia requires video. Only the shell's own frame is granted, and its video track is stopped immediately.
      grant({ video: request.frame, audio: 'loopback' })
    } else {
      grant({})
    }
  })
  ipcMain.on('teach:audio-ready', (event, payload) => {
    if (event.sender === teachModeService.sessionTabs?.win.webContents && event.senderFrame === event.sender.mainFrame) {
      teachModeService.receiveAudio(payload)
    }
  })

  // Recorder channels (any tab; validated against the recorded webContents)
  ipcMain.handle('teach:recorder-hello', (event) => teachModeService.recorderHello(event.sender.id))
  ipcMain.on('teach:event', (event, payload) => teachModeService.handleRecorderEvent(event.sender.id, payload))

  ipcMain.handle('teach:get-state', internalHandler((event) => teachModeService.getState(event.sender === tabsFor(event)?.win.webContents ? null : event.sender.id, tabsFor(event))))

  ipcMain.handle('teach:start', internalHandler((event) => {
    const tabs = tabsFor(event)
    const tab = tabs?.getTabByWebContentsId(event.sender.id)
    if (!tab) throw new Error('Start Teach Mode from a tab.')
    return teachModeService.start(tabs, tab.id)
  }))
  const ownerOnly = fn => internalHandler(event => {
    if (teachModeService.session && tabsFor(event) !== teachModeService.sessionTabs) {
      throw Error('Use the recording window to finish or cancel Teach Mode.')
    }
    return fn()
  })
  ipcMain.handle('teach:finish', ownerOnly(() => teachModeService.finish()))
  ipcMain.handle('teach:cancel', ownerOnly(() => teachModeService.cancel()))
  ipcMain.handle('teach:upload', internalHandler((event) => teachModeService.upload(winFor(event), tabsFor(event))))

  ipcMain.handle('teach:get-draft', internalHandler(() => teachModeService.getDraftForRenderer()))
  ipcMain.handle('teach:draft:save', internalHandler(async (_, payload) => ({ ok: true, ...(await teachModeService.saveDraft(payload)) })))
  ipcMain.handle('teach:draft:discard', internalHandler((_, { draftId } = {}) => teachModeService.discardDraft(draftId)))
  ipcMain.handle('teach:draft:retry', internalHandler((_, { draftId } = {}) => teachModeService.retryDraft(draftId)))
  ipcMain.handle('teach:draft:teach-again', internalHandler((event, { draftId } = {}) => teachModeService.teachAgain(tabsFor(event), draftId)))

  ipcMain.handle('workflows:list', internalHandler(() => ({ ok: true, items: workflowStore.list() })))
  ipcMain.handle('workflows:get', internalHandler((_, id) => ({ ok: true, workflow: workflowStore.get(id) })))
  ipcMain.handle('workflows:update', internalHandler((_, { id, patch } = {}) => {
    const workflow = workflowStore.update(id, patch || {})
    teachModeService.broadcast('workflows:changed', { id })
    return { ok: true, workflow }
  }))
  ipcMain.handle('workflows:delete', internalHandler(async (_, id) => {
    if (workflowStore.remove(id)) await taskSecrets.forgetAll(id)
    teachModeService.broadcast('workflows:changed', { id })
    return { ok: true }
  }))
  // Removes a saved sign-in from a task: its keychain password and its entry in workflows.json
  ipcMain.handle('workflows:forget-sign-in', internalHandler(async (_, { id, origin } = {}) => {
    workflowStore.filterSignIns(id, s => s.origin !== origin)
    await taskSecrets.forget(id, origin)
    teachModeService.broadcast('workflows:changed', { id })
    return { ok: true }
  }))

  let runningWorkflowId = null
  ipcMain.handle('workflows:get-running', internalHandler(() => ({ ok: true, workflowId: runningWorkflowId })))

  ipcMain.handle('workflows:run', internalHandler(async (event, { id, params } = {}) => {
    if (isAgentBusy()) throw new Error('Another task is already running. Stop it first.')
    if (teachModeService.session) throw new Error('Finish or cancel the Teach Mode recording first.')
    const workflow = workflowStore.get(id)
    if (!workflow) throw new Error('Task not found.')
    resolveParamValues(workflow, params) // validate required inputs before starting
    const credentials = await taskSecrets.credentialsFor(workflow) // saved sign-ins: filled in by LightSail, never sent to the AI

    const tabs = tabsFor(event)
    const win = winFor(event)
    const service = new AutoNavService(tabs, aiSettingsService, win)
    setActiveAutoNav(service)
    runningWorkflowId = workflow.id

    const finish = (status, extra = {}) => {
      runningWorkflowId = null
      workflowStore.recordRun(workflow.id, status)
      teachModeService.broadcast('workflow:run-finished', { workflowId: workflow.id, status, ...extra })
      teachModeService.broadcast('workflows:changed', { id: workflow.id })
    }

    service.startWorkflow(workflow, params || {}, {
      credentials,
      onStarted: ({ tabId }) => {
        teachModeService.broadcast('workflow:run-started', ({ tabs: t }) => ({
          workflowId: workflow.id,
          name: workflow.name,
          stepCount: workflow.steps.length,
          tabId,
          inThisWindow: t === tabs
        }))
      }
    }).then(result => {
      finish(mapRunStatus(result), { summary: result.summary, error: result.error })
    }).catch(err => {
      console.error('[workflows:run] failed:', err)
      teachModeService.broadcast('agent:status', { status: 'error', error: err.message })
      finish('error', { error: err.message })
    })

    return { ok: true }
  }))

  ipcMain.handle('workflows:stop', internalHandler(() => {
    getActiveAutoNav()?.stop()
    return { ok: true }
  }))
}

module.exports = { registerIpcHandlers }