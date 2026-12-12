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
    // Sign-ins typed while teaching, per site origin: { origin, username, password }. Kept out of
    // rawEvents, so a password never reaches the analysis prompt; saved to the OS keychain on save.
    this.signIns = new Map()
    this.identities = new Map() // origin -> { value, strong, page } (the username typed on that site)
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
    const url = String(payload.url || '').slice(0, 2000)
    const el = sanitizeEl(payload.el)
    const value = el?.isSensitive ? '' : (payload.value !== undefined ? String(payload.value).slice(0, 2000) : undefined)
    if (payload.type === 'input') this._noteSignIn(url, el, value, payload.secret)
    this._push({
      type: payload.type,
      t: Date.now(),
      url,
      el,
      value,
      key: payload.key ? String(payload.key).slice(0, 20) : undefined,
      dy: Number.isFinite(payload.dy) ? payload.dy : undefined
    })
  }

  /**
   * Remembers the password typed on a site, and the username that goes with it: the last value typed
   * on that site into a username-like field, else the last plain text field on the password's page.
   */
  _noteSignIn(url, el, value, secret) {
    const origin = originOf(url)
    if (!origin || !el) return
    const page = url.replace(/[?#].*$/, '')
    if (el.sensitiveKind === 'password') {
      if (typeof secret !== 'string' || !secret) return
      const id = this.identities.get(origin)
      const username = id && (id.strong || id.page === page) ? id.value : (this.signIns.get(origin)?.username || '')
      this.signIns.set(origin, { origin, username, password: secret.slice(0, 500) })
      return
    }
    if (el.isSensitive || !value || !isPlainTextField(el)) return
    const strong = looksLikeUsername(el)
    const known = this.identities.get(origin)
    if (!strong && known?.strong) return
    this.identities.set(origin, { value: value.trim().slice(0, 200), strong, page })
    const signIn = this.signIns.get(origin)
    if (signIn && !signIn.username && strong) signIn.username = value.trim().slice(0, 200)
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
      frames: this.frames.frames.slice(),
      signIns: [...this.signIns.values()].map(s => ({ ...s }))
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
    this.signIns.clear()
    this.identities.clear()
  }
}

function originOf(url) {
  try {
    const u = new URL(url)
    return /^https?:$/.test(u.protocol) ? u.origin : ''
  } catch (_) {
    return ''
  }
}

const PLAIN_TEXT_TYPES = new Set(['', 'text', 'email', 'tel', 'number'])

/** A single-line field a username could be typed into (not a search box). */
function isPlainTextField(el) {
  if (el.tag !== 'input' || !PLAIN_TEXT_TYPES.has(String(el.type || '').toLowerCase())) return false
  return el.role !== 'searchbox' && !/^(q|query|search)$/i.test(el.name || '')
}

function looksLikeUsername(el) {
  if (/username|email/i.test(el.autocomplete || '') || String(el.type || '').toLowerCase() === 'email') return true
  const hint = [el.name, el.placeholder, el.ariaLabel, el.text].join(' ')
  return /user|e-?mail|login|log-in|sign.?in|identifier|account|roll|registration|member|customer/i.test(hint)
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
    autocomplete: s(el.autocomplete, 60),
    contentEditable: Boolean(el.contentEditable),
    isSensitive: Boolean(el.isSensitive),
    sensitiveKind: ['password', 'code', 'card', 'other'].includes(el.sensitiveKind) ? el.sensitiveKind : undefined,
    selectors: Array.isArray(el.selectors) ? el.selectors.slice(0, 6).map(x => String(x).slice(0, 300)) : []
  }
}

module.exports = { RecordingSession }
