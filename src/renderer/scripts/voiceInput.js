/**
 * VoiceInputManager — reusable voice-to-text for LightSail.
 *
 * Mic → MediaRecorder (local) → IPC `voice:transcribe` → provider set in
 * Controls → AI Settings (Gemini or OpenAI) → text inserted into the target field.
 *
 * Usage:
 *   window.voiceInputManager.start(inputOrTextarea)
 *   window.voiceInputManager.start(el, { append: true })
 *   window.voiceInputManager.stop()      // finish and transcribe
 *   window.voiceInputManager.cancel()    // discard
 *
 * The dialog is styled entirely with theme.css tokens, so it follows light/dark.
 */

const VIM_BARS = 40
const VIM_METER_MS = 60

class VoiceInputManager {
  constructor() {
    this._mediaRecorder = null
    this._stream = null
    this._chunks = []
    this._overlay = null
    this._targetEl = null
    this._opts = {}
    this._isListening = false
    this._cancelled = false
    this._bars = []
    this._levels = []
    this._audioCtx = null
    this._meterTimer = null
    this._startedAt = 0
    this._hideTimer = null
    this._primaryAction = null
    this._secondaryAction = null

    this._injectStyles()
    this._buildOverlay()
  }

  /* ─────────────── Public API ─────────────── */

  /**
   * Start recording and transcribe into targetEl.
   * @param {HTMLInputElement|HTMLTextAreaElement} targetEl
   * @param {object} [opts]
   * @param {boolean} [opts.append=false]  append to existing text
   * @param {HTMLElement} [opts.container] optional container to mount the dialog in
   */
  async start(targetEl, opts = {}) {
    if (this._isListening) this.stop()
    clearTimeout(this._hideTimer)

    this._targetEl = targetEl
    this._opts = opts
    this._chunks = []
    this._cancelled = false

    // Inside a side panel the dialog mounts in that panel, so the tab's native view can't cover it
    this._attachToContainer(targetEl, opts)

    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    } catch (err) {
      this._show()
      this._setError('Microphone blocked', 'Allow microphone access for LightSail, then try again.')
      return
    }

    this._stream = stream
    this._isListening = true
    this._show()
    this._setState('recording')
    this._startMeter(stream)

    const mimeType = this._pickMimeType()
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {})
    this._mediaRecorder = recorder

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this._chunks.push(e.data)
    }

    recorder.onstop = async () => {
      this._stopMic()
      this._stopMeter()

      if (this._cancelled) {
        this._chunks = []
        this._hide()
        return
      }

      this._setState('transcribing')
      const blob = new Blob(this._chunks, { type: mimeType || 'audio/webm' })
      this._chunks = []

      if (blob.size === 0) {
        this._setError('Nothing recorded', 'No audio reached the microphone. Check your input device and try again.')
        return
      }

      try {
        const uint8 = new Uint8Array(await blob.arrayBuffer())
        const result = await window.electronAPI.transcribeAudio({
          audioData: Array.from(uint8),
          mimeType: mimeType || 'audio/webm'
        })

        if (this._cancelled) { this._hide(); return }

        if (result.error) {
          this._setError('Couldn’t transcribe', result.error)
          return
        }

        const transcript = (result.text || '').trim()
        if (!transcript) {
          this._setError('No speech detected', 'Try again and speak a little closer to the mic.')
          return
        }

        const existing = opts.append ? (targetEl?.value || '') : ''
        const full = (existing + (existing ? ' ' : '') + transcript).trim()
        if (targetEl) {
          targetEl.value = full
          targetEl.dispatchEvent(new Event('input', { bubbles: true }))
          targetEl.dispatchEvent(new Event('change', { bubbles: true }))
        }

        this._setState('done', transcript)
        this._hideTimer = setTimeout(() => {
          this._hide()
          targetEl?.focus()
        }, 900)
      } catch (err) {
        console.error('[VoiceInput] Transcription error:', err)
        this._setError('Couldn’t transcribe', err.message || 'Something went wrong.')
      }
    }

    recorder.onerror = (e) => {
      console.error('[VoiceInput] MediaRecorder error:', e)
      this._isListening = false
      this._stopMic()
      this._stopMeter()
      this._setError('Recording stopped', 'The microphone stopped unexpectedly.')
    }

    recorder.start(250)
  }

  stop() {
    if (this._mediaRecorder && this._mediaRecorder.state !== 'inactive') {
      this._mediaRecorder.stop()   // → onstop → transcribe
    } else {
      this._stopMic()
      this._stopMeter()
    }
    this._isListening = false
  }

  cancel() {
    this._closeAndDismiss()
  }

  isListening() {
    return this._isListening
  }

  /* ─────────────── Recording internals ─────────────── */

  _stopMic() {
    if (this._stream) {
      this._stream.getTracks().forEach(t => t.stop())
      this._stream = null
    }
    if (this._mediaRecorder && this._mediaRecorder.state !== 'inactive') {
      try { this._mediaRecorder.stop() } catch (_) {}
    }
    this._mediaRecorder = null
  }

  _pickMimeType() {
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/ogg', 'audio/mp4']
    return types.find(t => MediaRecorder.isTypeSupported(t)) || ''
  }

  /** Level meter driven by the actual mic signal (scrolling RMS history) + elapsed timer. */
  _startMeter(stream) {
    this._startedAt = Date.now()
    this._levels = new Array(VIM_BARS).fill(0)
    let analyser = null
    let buffer = null
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext
      this._audioCtx = new Ctx()
      analyser = this._audioCtx.createAnalyser()
      analyser.fftSize = 1024
      this._audioCtx.createMediaStreamSource(stream).connect(analyser)
      buffer = new Uint8Array(analyser.fftSize)
    } catch (_) {
      analyser = null  // no meter, timer still runs
    }

    const tick = () => {
      if (analyser) {
        analyser.getByteTimeDomainData(buffer)
        let sum = 0
        for (let i = 0; i < buffer.length; i++) {
          const x = (buffer[i] - 128) / 128
          sum += x * x
        }
        const level = Math.min(1, Math.sqrt(sum / buffer.length) * 5)
        this._levels.push(level)
        this._levels.shift()
        this._renderLevels()
      }
      this._renderTimer()
      this._meterTimer = setTimeout(tick, VIM_METER_MS)
    }
    tick()
  }

  _stopMeter() {
    clearTimeout(this._meterTimer)
    this._meterTimer = null
    if (this._audioCtx) {
      this._audioCtx.close().catch(() => {})
      this._audioCtx = null
    }
  }

  _renderLevels() {
    const max = this._overlay.classList.contains('vim-in-panel') ? 22 : 28
    this._bars.forEach((bar, i) => {
      bar.style.height = `${Math.max(2, Math.round(this._levels[i] * max))}px`
    })
  }

  _resetLevels() {
    this._levels = new Array(VIM_BARS).fill(0)
    this._bars.forEach(bar => { bar.style.height = '2px' })
  }

  _renderTimer() {
    const secs = Math.floor((Date.now() - this._startedAt) / 1000)
    const text = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`
    if (this._timerEl.textContent !== text) this._timerEl.textContent = text
  }

  /* ─────────────── Container ─────────────── */

  _attachToContainer(targetEl, opts = {}) {
    const container = opts.container ||
      targetEl?.closest?.('#ask-ai-panel, .ask-ai-panel, aside, [data-voice-container]') ||
      null
    const parent = container || document.body
    if (this._overlay.parentElement !== parent) parent.appendChild(this._overlay)
    this._overlay.classList.toggle('vim-in-panel', Boolean(container))
  }

  /* ─────────────── Dialog ─────────────── */

  _buildOverlay() {
    const overlay = document.createElement('div')
    overlay.id = 'vim-overlay'
    overlay.innerHTML = `
      <div id="vim-modal" role="dialog" aria-modal="true" aria-labelledby="vim-title">
        <div class="vim-head">
          <span class="vim-indicator" aria-hidden="true"></span>
          <span id="vim-title" class="vim-title">Recording</span>
          <span id="vim-timer" class="vim-timer">00:00</span>
        </div>
        <div class="vim-meter" aria-hidden="true">${'<span class="vim-bar"></span>'.repeat(VIM_BARS)}</div>
        <p id="vim-message" class="vim-message" aria-live="polite"></p>
        <div class="vim-actions">
          <button type="button" id="vim-secondary" class="vim-btn">Cancel</button>
          <button type="button" id="vim-primary" class="vim-btn vim-btn-primary">Done</button>
        </div>
      </div>
    `

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) this._closeAndDismiss()
    })
    this._primaryBtn = overlay.querySelector('#vim-primary')
    this._secondaryBtn = overlay.querySelector('#vim-secondary')
    this._primaryBtn.addEventListener('click', () => this._primaryAction?.())
    this._secondaryBtn.addEventListener('click', () => this._secondaryAction?.())

    document.addEventListener('keydown', (e) => {
      if (!this._overlay.classList.contains('vim-visible')) return
      if (e.key === 'Escape') {
        e.preventDefault()
        this._closeAndDismiss()
      } else if (e.key === 'Enter' && this._isListening) {
        e.preventDefault()
        this.stop()
      }
    }, true)

    document.body.appendChild(overlay)
    this._overlay = overlay
    this._titleEl = overlay.querySelector('#vim-title')
    this._timerEl = overlay.querySelector('#vim-timer')
    this._messageEl = overlay.querySelector('#vim-message')
    this._bars = Array.from(overlay.querySelectorAll('.vim-bar'))
  }

  /**
   * recording | transcribing | done | error
   * Buttons are reassigned per state so the dialog never shows a control that does nothing.
   */
  _setState(state, detail = '') {
    const o = this._overlay
    o.dataset.state = state
    this._timerEl.hidden = state !== 'recording'

    if (state === 'recording') {
      this._titleEl.textContent = 'Recording'
      this._messageEl.textContent = 'Speak, then press Done. Esc cancels.'
      this._resetLevels()
      this._setButtons({ secondary: ['Cancel', () => this._closeAndDismiss()], primary: ['Done', () => this.stop()] })
      this._primaryBtn.focus({ preventScroll: true })
    } else if (state === 'transcribing') {
      this._titleEl.textContent = 'Transcribing…'
      this._messageEl.textContent = 'Converting your recording to text.'
      this._setButtons({ secondary: ['Cancel', () => this._closeAndDismiss()] })
    } else if (state === 'done') {
      this._titleEl.textContent = 'Added to the text field'
      this._messageEl.textContent = `“${detail}”`
      this._setButtons({})
    }
  }

  _setError(title, message) {
    this._isListening = false
    this._overlay.dataset.state = 'error'
    this._timerEl.hidden = true
    this._titleEl.textContent = title
    this._messageEl.textContent = message
    this._resetLevels()
    const target = this._targetEl
    const opts = this._opts
    this._setButtons({
      secondary: ['Close', () => this._closeAndDismiss()],
      primary: ['Try again', () => this.start(target, opts)]
    })
    this._primaryBtn.focus({ preventScroll: true })
  }

  _setButtons({ primary = null, secondary = null }) {
    this._primaryBtn.hidden = !primary
    this._secondaryBtn.hidden = !secondary
    if (primary) this._primaryBtn.textContent = primary[0]
    if (secondary) this._secondaryBtn.textContent = secondary[0]
    this._primaryAction = primary ? primary[1] : null
    this._secondaryAction = secondary ? secondary[1] : null
  }

  _show() {
    clearTimeout(this._hideTimer)
    this._overlay.classList.add('vim-visible')
  }

  _hide() {
    this._overlay.classList.remove('vim-visible')
  }

  _closeAndDismiss() {
    clearTimeout(this._hideTimer)
    this._cancelled = true
    this._isListening = false
    this._stopMeter()
    this._stopMic()
    this._hide()
  }

  /* ─────────────── Styles (theme.css tokens only) ─────────────── */

  _injectStyles() {
    if (document.getElementById('vim-styles')) return
    const style = document.createElement('style')
    style.id = 'vim-styles'
    style.textContent = `
      #vim-overlay {
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        box-sizing: border-box;
        background: var(--overlay);
        opacity: 0;
        visibility: hidden;
        transition: opacity var(--fast), visibility 0s linear 0.15s;
      }
      #vim-overlay.vim-visible {
        opacity: 1;
        visibility: visible;
        transition: opacity var(--fast);
      }
      #vim-overlay.vim-in-panel {
        position: absolute;
        z-index: 1000;
        align-items: flex-end;
        padding: 12px;
        background: color-mix(in srgb, var(--bg) 55%, transparent);
        border-radius: inherit;
      }

      #vim-modal {
        width: 380px;
        max-width: 100%;
        box-sizing: border-box;
        padding: 18px 18px 14px;
        border: 1px solid var(--border-strong);
        border-radius: var(--r-lg);
        background: var(--bg-elevated);
        color: var(--text-primary);
        box-shadow: var(--shadow-lg);
        font-family: var(--font-sans);
        transform: translateY(6px);
        transition: transform var(--transition);
      }
      #vim-overlay.vim-visible #vim-modal { transform: none; }
      #vim-overlay.vim-in-panel #vim-modal { width: 100%; }

      #vim-overlay .vim-head {
        display: flex;
        align-items: center;
        gap: 9px;
        min-height: 20px;
      }
      #vim-overlay .vim-indicator {
        width: 9px;
        height: 9px;
        flex-shrink: 0;
        border-radius: 50%;
        background: var(--text-muted);
        box-sizing: border-box;
      }
      #vim-overlay[data-state="recording"] .vim-indicator {
        background: var(--rec);
        animation: vim-blink 1.2s ease-in-out infinite;
      }
      #vim-overlay[data-state="transcribing"] .vim-indicator {
        width: 12px;
        height: 12px;
        background: none;
        border: 2px solid var(--border-strong);
        border-top-color: var(--text-primary);
        animation: vim-spin 0.8s linear infinite;
      }
      #vim-overlay[data-state="done"] .vim-indicator { background: var(--success); }
      #vim-overlay[data-state="error"] .vim-indicator { background: var(--danger); }

      #vim-overlay .vim-title {
        flex: 1;
        min-width: 0;
        font-size: var(--fs-md);
        font-weight: 500;
      }
      #vim-overlay .vim-timer {
        font-size: var(--fs-sm);
        color: var(--text-secondary);
        font-variant-numeric: tabular-nums;
      }

      #vim-overlay .vim-meter {
        display: flex;
        align-items: center;
        justify-content: space-between;
        height: 40px;
        margin: 14px 0 10px;
        padding: 0 12px;
        border-radius: var(--r-md);
        background: var(--surface);
      }
      #vim-overlay.vim-in-panel .vim-meter { height: 34px; }
      #vim-overlay .vim-bar {
        width: 3px;
        height: 2px;
        border-radius: 2px;
        background: var(--text-secondary);
        transition: height 60ms linear;
      }
      #vim-overlay:not([data-state="recording"]) .vim-bar { background: var(--border-strong); }

      #vim-overlay .vim-message {
        margin: 0;
        min-height: 1.4em;
        font-size: var(--fs-sm);
        line-height: 1.45;
        color: var(--text-secondary);
        overflow-wrap: anywhere;
        max-height: 6.5em;
        overflow-y: auto;
      }
      #vim-overlay[data-state="error"] .vim-message { color: var(--text-primary); }

      #vim-overlay .vim-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 14px;
      }
      #vim-overlay .vim-actions:not(:has(.vim-btn:not([hidden]))) { display: none; }
      #vim-overlay .vim-btn {
        height: 34px;
        padding: 0 16px;
        border: none;
        border-radius: var(--r-pill);
        background: var(--surface-2);
        color: var(--text-primary);
        font-family: inherit;
        font-size: var(--fs-sm);
        font-weight: 500;
        cursor: pointer;
        transition: background var(--fast);
      }
      #vim-overlay .vim-btn:hover { background: var(--surface-3); }
      #vim-overlay .vim-btn[hidden] { display: none; }
      #vim-overlay .vim-btn-primary { background: var(--c-brand); color: var(--on-brand); }
      #vim-overlay .vim-btn-primary:hover { background: var(--c-brand-hover); }
      #vim-overlay .vim-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

      @keyframes vim-blink { 50% { opacity: 0.35; } }
      @keyframes vim-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) {
        #vim-overlay .vim-indicator { animation: none !important; }
        #vim-modal { transition: none; }
      }
    `
    document.head.appendChild(style)
  }
}

// Shared singleton: window.voiceInputManager.start(inputEl)
window.voiceInputManager = new VoiceInputManager()
