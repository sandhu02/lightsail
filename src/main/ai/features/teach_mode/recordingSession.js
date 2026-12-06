/**
 * One Teach Mode recording following the active tab of its originating window.
 * Collects raw DOM events (from the tab preload) + navigation events (from main) + frames.
 */

const crypto = require('crypto')
const { FrameCapturer } = require('./frameCapturer')
const { normalizeEvents, countActions } = require('./eventNormalizer')
const { LIMITS } = require('./teachModeTypes')

const ALLOWED_EVENT_TYPES = new Set(['click', 'input', 'select', 'key', 'submit', 'copy', 'paste', 'scroll'])

class RecordingSession {
  /**
   * @param {Object} opts
   * @param {import('../../../TabsManager')} opts.tabs
   * @param {number} opts.tabId
   * @param {() => void} opts.onChange   - action count changed
   * @param {(reason: string) => void} opts.onAutoStop - limit reached / tab closed
   */
  constructor({ tabs, tabId, onChange, onAutoStop }) {
    this.id = crypto.randomUUID()
    this.tabs = tabs
    this.tabId = tabId
    this.onChange = onChange || (() => {})
    this.onAutoStop = onAutoStop || (() => {})
    this.startedAt = Date.now()
    this.rawEvents = []
    this.actionCount = 0
    this.attachedWc = null
    this.listeners = null
    this.stopped = false
    this.frames = new FrameCapturer(() => this.getWebContents())
    this.limitTimer = null
  }

  getWebContents() {
    const wc = this.tabs?.tabs?.get(this.tabId)?.view?.webContents
    return wc && !wc.isDestroyed() ? wc : null
  }

  start() {
    this.onTabChanged = id => {
      if (this.finishing || this.stopped || this.tabId === id) return
      if (this.tabs.tabs.get(id)?.isGhost) {
        this.onAutoStop('Teach recording finished before entering Ghost Mode.')
        return
      }
      this.tabId = id
      this._ensureAttached()
      this._pushNavigation(this.getWebContents()?.getURL())
      this.onChange()
    }
    this.tabs.on('active-tab-changed', this.onTabChanged)
    this._ensureAttached()
    this.frames.start()
    this.limitTimer = setTimeout(() => this.onAutoStop('Recording limit reached (10 minutes).'), LIMITS.MAX_RECORDING_MS)
    this._watchdog = setInterval(() => this._ensureAttached(), 1500)
  }

  /** Re-attaches listeners if the tab's view was replaced (e.g. partition swap). */
  _ensureAttached() {
    if (this.stopped) return
    const wc = this.getWebContents()
    if (!wc) {
      if (!this.tabs?.tabs?.has(this.tabId)) this.onAutoStop('The recorded tab was closed.')
      return
    }
    if (this.attachedWc === wc) return
    this._detach()

    const onNavigate = (_e, url) => this._pushNavigation(url)
    const onInPage = (_e, url, isMainFrame) => { if (isMainFrame) this._pushNavigation(url) }
    const onLoad = () => {
      this._arm(wc)
      setTimeout(() => this.frames.capture('navigation'), 800)
    }
    const onDestroyed = () => setTimeout(() => this._ensureAttached(), 50)

    wc.on('did-navigate', onNavigate)
    wc.on('did-navigate-in-page', onInPage)
    wc.on('did-finish-load', onLoad)
    wc.once('destroyed', onDestroyed)
    this.attachedWc = wc
    this.listeners = { onNavigate, onInPage, onLoad, onDestroyed }
    this._arm(wc)
  }

  _detach() {
    const wc = this.attachedWc
    if (wc && !wc.isDestroyed() && this.listeners) {
      wc.removeListener('did-navigate', this.listeners.onNavigate)
      wc.removeListener('did-navigate-in-page', this.listeners.onInPage)
      wc.removeListener('did-finish-load', this.listeners.onLoad)
      wc.removeListener('destroyed', this.listeners.onDestroyed)
      try { wc.send('teach:disarm') } catch (_) {}
    }
    this.attachedWc = null
    this.listeners = null
  }

  _arm(wc) {
    try { wc.send('teach:arm', { sessionId: this.id }) } catch (_) {}
  }

  /** True if this webContents belongs to the recorded tab. */
  ownsWebContents(webContentsId) {
    const wc = this.getWebContents()
    return Boolean(wc && wc.id === webContentsId)
  }

  _pushNavigation(url) {
    if (this.stopped || !/^https?:/i.test(String(url || ''))) return
    this._push({ type: 'navigate', t: Date.now(), url: String(url) })
  }

  /** Raw event from the tab preload (already validated for sender). */
  addRecorderEvent(payload) {
    if (this.stopped || !payload || typeof payload !== 'object') return
    if (payload.type === 'pre') {
      this.frames.capture('pre')
      return
    }
    if (!ALLOWED_EVENT_TYPES.has(payload.type)) return
    this._push({
      type: payload.type,
      t: Date.now(),
      url: String(payload.url || '').slice(0, 2000),
      el: sanitizeEl(payload.el),
      value: payload.el?.isSensitive ? '' : (payload.value !== undefined ? String(payload.value).slice(0, 2000) : undefined),
      key: payload.key ? String(payload.key).slice(0, 20) : undefined,
      dy: Number.isFinite(payload.dy) ? payload.dy : undefined
    })
  }

  _push(event) {
    this.rawEvents.push(event)
    if (this.rawEvents.length >= LIMITS.MAX_RAW_EVENTS) {
      this.onAutoStop('Recording limit reached (too many actions).')
      return
    }
    const count = countActions(normalizeEvents(this.rawEvents))
    if (count !== this.actionCount) {
      this.actionCount = count
      this.onChange()
    }
  }

  /** Stops capturing; returns the collected data. */
  async stop() {
    if (this.stopped) return this.result()
    await this.frames.capture('end').catch(() => {})
    this.stopped = true
    this.frames.stop()
    clearTimeout(this.limitTimer)
    clearInterval(this._watchdog)
    this._detach()
    this.tabs.off('active-tab-changed', this.onTabChanged)
    return this.result()
  }

  result() {
    return {
      sessionId: this.id,
      tabId: this.tabId,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      actions: normalizeEvents(this.rawEvents),
      frames: this.frames.frames.slice()
    }
  }

  discard() {
    this.stopped = true
    this.frames.stop()
    this.frames.clear()
    clearTimeout(this.limitTimer)
    clearInterval(this._watchdog)
    this._detach()
    this.tabs.off('active-tab-changed', this.onTabChanged)
    this.rawEvents = []
  }
}

function sanitizeEl(el) {
  if (!el || typeof el !== 'object') return undefined
  const s = (v, max = 120) => (v === undefined || v === null || v === '' ? undefined : String(v).slice(0, max))
  return {
    tag: s(el.tag, 20),
    role: s(el.role, 40),
    type: s(el.type, 30),
    text: s(el.text, 80),
    ariaLabel: s(el.ariaLabel),
    placeholder: s(el.placeholder),
    name: s(el.name, 80),
    href: s(el.href, 300),
    contentEditable: Boolean(el.contentEditable),
    isSensitive: Boolean(el.isSensitive),
    selectors: Array.isArray(el.selectors) ? el.selectors.slice(0, 6).map(x => String(x).slice(0, 300)) : []
  }
}

module.exports = { RecordingSession }
