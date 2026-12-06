// The shell survives navigation. Each enabled interval becomes an independently decodable clip.
;(() => {
  let current = null
  const notice = document.getElementById('teach-bar-notice')
  const buttons = { mic: document.getElementById('teach-mic'), device: document.getElementById('teach-device') }
  const supportsDevice = window.windowChrome.platform === 'win32'

  function renderButtons() {
    for (const [source, button] of Object.entries(buttons)) {
      const entry = current?.active.get(source)
      button.disabled = !current || current.closing || (source === 'device' && !supportsDevice)
      button.setAttribute('aria-pressed', String(Boolean(entry?.recorder)))
      button.setAttribute('aria-busy', String(Boolean(entry && !entry.recorder)))
    }
  }
  if (!supportsDevice) buttons.device.title = 'Device audio capture is available on Windows'

  function stopSource(session, source) {
    const entry = session.active.get(source)
    if (!entry) return
    session.active.delete(source)
    if (entry.recorder?.state === 'recording') entry.recorder.stop()
    entry.stream?.getTracks().forEach(track => track.stop())
    renderButtons()
  }

  async function toggle(source) {
    const session = current
    if (!session || session.closing) return
    if (session.active.has(source)) return stopSource(session, source)
    const entry = {}
    session.active.set(source, entry)
    renderButtons()
    try {
      const stream = source === 'mic'
        ? await navigator.mediaDevices.getUserMedia({ audio: true })
        : await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
      stream.getVideoTracks().forEach(track => track.stop())
      if (session !== current || session.closing || session.active.get(source) !== entry) {
        stream.getTracks().forEach(track => track.stop())
        return
      }
      entry.stream = stream
      const tracks = stream.getAudioTracks()
      if (!tracks.length) throw new Error('No audio track is available.')
      const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 })
      entry.recorder = recorder
      const chunks = []
      const offset = Date.now() - session.startedAt
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      const clip = new Promise(resolve => {
        recorder.onstop = () => resolve({ source, offset, blob: new Blob(chunks, { type: 'audio/webm' }) })
      })
      recorder.onerror = () => {
        session.error = 'Audio capture was interrupted. Review the recorded instructions.'
        notice.textContent = session.error
        stopSource(session, source)
      }
      tracks[0].onended = () => {
        if (session.active.get(source) === entry) {
          notice.textContent = 'Audio source disconnected'
          stopSource(session, source)
        }
      }
      recorder.start(1000)
      session.clips.push(clip)
      notice.textContent = 'Enabled audio will be analyzed by Gemini'
    } catch (error) {
      if (session.active.get(source) === entry) {
        stopSource(session, source)
        notice.textContent = (source === 'mic' ? 'Microphone' : 'Device audio') + ' unavailable: ' + error.message
      }
    }
    renderButtons()
  }

  function close(session) {
    session.closing = true
    for (const source of session.active.keys()) stopSource(session, source)
    renderButtons()
  }
  function update(state) {
    const id = state?.state === 'recording' && state.inThisWindow ? state.sessionId : null
    if (current?.id === id) return
    if (current) close(current)
    current = id ? { id, startedAt: state.startedAt, active: new Map(), clips: [], closing: false } : null
    renderButtons()
  }

  for (const [source, button] of Object.entries(buttons)) button.addEventListener('click', () => toggle(source))
  window.teachAudio.onFlush(async id => {
    const session = current
    if (session?.id !== id) return window.teachAudio.flushed(id, [])
    close(session)
    try {
      const clips = await Promise.all(session.clips)
      const data = await Promise.all(clips.filter(c => c.blob.size).map(async ({ source, offset, blob }) => ({
        source, offset, bytes: new Uint8Array(await blob.arrayBuffer())
      })))
      window.teachAudio.flushed(id, data, session.error)
    } catch (error) {
      window.teachAudio.flushed(id, [], error.message)
    }
  })
  window.addEventListener('pagehide', () => { if (current) close(current) })
  window.teach.onState(update)
  window.teach.getState().then(update).catch(() => {})
})()
