const { contextBridge, ipcRenderer } = require('electron')

function isInternalPage() {
  try {
    return window.location.protocol === 'file:'
  } catch (_) {
    return false
  }
}

contextBridge.exposeInMainWorld('aiSettings', {
  get: () => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:settings:get')
  },
  update: (settings) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:settings:update', settings)
  },
  setApiKey: (provider, apiKey) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:key:set', { provider, apiKey })
  },
  clearApiKey: (provider) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:key:clear', provider)
  },
  updateVoiceSettings: (settings) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:voice-settings:update', settings)
  },
  setVoiceApiKey: (provider, apiKey) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:voice-key:set', { provider, apiKey })
  },
  clearVoiceApiKey: (provider) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:voice-key:clear', provider)
  },
  updateTeachSettings: (settings) => {
    if (!isInternalPage()) throw new Error('AI settings are available only on internal pages.')
    return ipcRenderer.invoke('ai:teach-settings:update', settings)
  }
})

contextBridge.exposeInMainWorld('internal', {
  getBrowsingHistory: () => ipcRenderer.invoke('main:browsingHistory')
})

contextBridge.exposeInMainWorld('ghostMode', {
  getState: () => {
    if (!isInternalPage()) throw new Error('ghostMode is only available on internal pages.')
    return ipcRenderer.invoke('tab:get-ghost-state')
  },
  toggle: () => {
    if (!isInternalPage()) throw new Error('ghostMode is only available on internal pages.')
    return ipcRenderer.invoke('tab:toggle-ghost-mode')
  },
  navigate: (url) => {
    if (!isInternalPage()) throw new Error('ghostMode is only available on internal pages.')
    ipcRenderer.send('tab:navigate-ghost', url)
  },
  getSavedWallpaper: () => {
    if (!isInternalPage()) throw new Error('ghostMode is only available on internal pages.')
    return ipcRenderer.invoke('wallpaper:get')
  },
  syncWallpaper: (wallpaper) => {
    if (!isInternalPage()) throw new Error('ghostMode is only available on internal pages.')
    ipcRenderer.send('wallpaper:sync', wallpaper)
  }
})

contextBridge.exposeInMainWorld('downloads', {
  getHistory: () => ipcRenderer.invoke('downloads:getHistory'),
  getActive: () => ipcRenderer.invoke('downloads:getActive'),
  clearHistory: () => ipcRenderer.invoke('downloads:clearHistory'),
  showFile: (filePath) => ipcRenderer.send('downloads:showFile', filePath),
  pause: (downloadId) => ipcRenderer.send('downloads:pause', downloadId),
  resume: (downloadId) => ipcRenderer.send('downloads:resume', downloadId),
  cancel: (downloadId) => ipcRenderer.send('downloads:cancel', downloadId)
})

contextBridge.exposeInMainWorld('auth', {
  start: () => ipcRenderer.send('auth:start'),
  on: (event, cb) => ipcRenderer.on(`auth:${event}`, (_, data) => cb(data))
})

contextBridge.exposeInMainWorld('electronAPI', {
  transcribeAudio: (payload) => {
    if (!isInternalPage()) throw new Error('transcribeAudio is only available on internal pages.')
    return ipcRenderer.invoke('voice:transcribe', payload)
  },
  on: (channel, callback) => {
    const validChannels = ['download:started', 'download:progress', 'download:finished', 'download:indicator']
    if (validChannels.includes(channel)) {
      ipcRenderer.on(channel, (event, ...args) => callback(...args))
    }
  },
  off: (channel, callback) => {
    const validChannels = ['download:started', 'download:progress', 'download:finished', 'download:indicator']
    if (validChannels.includes(channel)) {
      ipcRenderer.off(channel, callback)
    }
  }
})

// ── History + bookmarks: internal pages only (main also rejects other senders) ──
if (isInternalPage()) {
  contextBridge.exposeInMainWorld('lightSailHistory', {
    list: (opts) => ipcRenderer.invoke('history:list', opts || {}),
    remove: (id) => ipcRenderer.invoke('history:delete', id),
    clear: () => ipcRenderer.invoke('history:clear'),
    smartSearch: (query) => ipcRenderer.invoke('history:smart-search', query),
    indexStatus: () => ipcRenderer.invoke('history:index-status'),
    setIndexSettings: (settings) => ipcRenderer.invoke('history:index-settings', settings || {}),
    onChanged: (cb) => ipcRenderer.on('history:changed', () => cb())
  })

  contextBridge.exposeInMainWorld('bookmarks', {
    list: () => ipcRenderer.invoke('bookmarks:list'),
    add: (bookmark) => ipcRenderer.invoke('bookmarks:add', bookmark),
    remove: (id) => ipcRenderer.invoke('bookmarks:remove', id),
    update: (id, changes) => ipcRenderer.invoke('bookmarks:update', { id, ...changes }),
    onChanged: (cb) => ipcRenderer.on('bookmarks:changed', (_, items) => cb(items))
  })
}

// ── Teach Mode: bridges for internal pages (Home / Tasks) ─────────────────────
if (isInternalPage()) {
  contextBridge.exposeInMainWorld('teach', {
    start: () => ipcRenderer.invoke('teach:start'),
    finish: () => ipcRenderer.invoke('teach:finish'),
    cancel: () => ipcRenderer.invoke('teach:cancel'),
    getState: () => ipcRenderer.invoke('teach:get-state'),
    upload: () => ipcRenderer.invoke('teach:upload'),
    getDraft: () => ipcRenderer.invoke('teach:get-draft'),
    saveDraft: (payload) => ipcRenderer.invoke('teach:draft:save', payload),
    discardDraft: (draftId) => ipcRenderer.invoke('teach:draft:discard', { draftId }),
    retryDraft: (draftId) => ipcRenderer.invoke('teach:draft:retry', { draftId }),
    teachAgain: (draftId) => ipcRenderer.invoke('teach:draft:teach-again', { draftId }),
    onState: (cb) => ipcRenderer.on('teach:state', (_, data) => cb(data)),
    onDraft: (cb) => ipcRenderer.on('teach:draft', (_, data) => cb(data))
  })

  contextBridge.exposeInMainWorld('workflows', {
    list: () => ipcRenderer.invoke('workflows:list'),
    get: (id) => ipcRenderer.invoke('workflows:get', id),
    update: (id, patch) => ipcRenderer.invoke('workflows:update', { id, patch }),
    remove: (id) => ipcRenderer.invoke('workflows:delete', id),
    forgetSignIn: (id, origin) => ipcRenderer.invoke('workflows:forget-sign-in', { id, origin }),
    run: (id, params) => ipcRenderer.invoke('workflows:run', { id, params }),
    stop: () => ipcRenderer.invoke('workflows:stop'),
    getRunning: () => ipcRenderer.invoke('workflows:get-running'),
    onChanged: (cb) => ipcRenderer.on('workflows:changed', (_, data) => cb(data)),
    onRunStarted: (cb) => ipcRenderer.on('workflow:run-started', (_, data) => cb(data)),
    onRunFinished: (cb) => ipcRenderer.on('workflow:run-finished', (_, data) => cb(data))
  })
}

// ── Teach Mode recorder (web pages only) ──────────────────────────────────────
// Runs in the preload's isolated world: the page cannot see or spoof it.
// Inline here because sandboxed preloads cannot require() local files.
// Records only while main has armed this tab (teach:arm / teach:recorder-hello).
if (!isInternalPage()) {
  (function setupTeachRecorder() {
    let sessionId = null
    const pendingInputs = new Map() // element -> timeout id
    let scrollTimer = null
    let scrollStartY = 0

    const INTERACTIVE = 'a, button, input, textarea, select, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [role="switch"], [contenteditable=""], [contenteditable="true"], [onclick]'
    const CARD_NAME = /cvv|cvc|card.?num|ccnum|security.?code/i
    const CODE_NAME = /otp|passcode|one.?time|verification.?code|2fa|mfa|totp/i
    const PASSWORD_NAME = /pass|\bpin\b/i
    const ID_OK = /^[A-Za-z][\w-]*$/
    const ID_GENERATED = /\d{3,}/

    function send(payload) {
      if (!sessionId) return
      try {
        ipcRenderer.send('teach:event', Object.assign({ sessionId, url: location.href }, payload))
      } catch (_) {}
    }

    function cssEscape(value) {
      try { return CSS.escape(value) } catch (_) { return String(value).replace(/["\\]/g, '\\$&') }
    }

    function isUnique(selector) {
      try { return document.querySelectorAll(selector).length === 1 } catch (_) { return false }
    }

    function implicitRole(el) {
      const tag = el.tagName.toLowerCase()
      if (tag === 'a') return 'link'
      if (tag === 'button' || tag === 'summary') return 'button'
      if (tag === 'select') return 'combobox'
      if (tag === 'textarea') return 'textbox'
      if (tag === 'input') {
        const t = (el.getAttribute('type') || 'text').toLowerCase()
        if (t === 'checkbox' || t === 'radio') return t
        if (t === 'button' || t === 'submit' || t === 'reset') return 'button'
        return t === 'search' ? 'searchbox' : 'textbox'
      }
      if (el.isContentEditable) return 'textbox'
      return ''
    }

    /**
     * 'password' | 'code' (one-time code) | 'card' | 'other' for fields whose value must never reach
     * the AI; otherwise ''. Only a real password input's value is kept (out of band, for the saved
     * sign-in); every other kind never leaves the page.
     */
    function sensitiveKind(el) {
      if (!el || !el.getAttribute) return ''
      const type = (el.getAttribute('type') || '').toLowerCase()
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase()
      const names = (el.getAttribute('name') || '') + ' ' + (el.id || '')
      if (/cc-/.test(ac) || CARD_NAME.test(names)) return 'card'
      if (ac.includes('one-time-code') || CODE_NAME.test(names)) return 'code'
      if (type === 'password' || /current-password|new-password/.test(ac)) return 'password'
      if (PASSWORD_NAME.test(names)) return 'other' // e.g. a text "pin" field: masked, not saved
      return ''
    }

    function pathSelector(el) {
      const parts = []
      let node = el
      for (let depth = 0; node && node.nodeType === 1 && depth < 5; depth++) {
        const tag = node.tagName.toLowerCase()
        if (node.id && ID_OK.test(node.id) && !ID_GENERATED.test(node.id)) {
          parts.unshift('#' + cssEscape(node.id))
          break
        }
        const parent = node.parentElement
        if (!parent) { parts.unshift(tag); break }
        const siblings = Array.from(parent.children).filter(c => c.tagName === node.tagName)
        parts.unshift(siblings.length > 1 ? tag + ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : tag)
        node = parent
      }
      return parts.join(' > ')
    }

    function buildSelectors(el) {
      const tag = el.tagName.toLowerCase()
      const out = []
      const add = (s) => { if (s && !out.includes(s) && isUnique(s)) out.push(s) }
      if (el.id && ID_OK.test(el.id) && !ID_GENERATED.test(el.id)) add('#' + cssEscape(el.id))
      for (const attr of ['data-testid', 'data-test', 'data-qa', 'data-cy']) {
        const v = el.getAttribute(attr)
        if (v) add('[' + attr + '="' + cssEscape(v) + '"]')
      }
      const name = el.getAttribute('name')
      if (name) add(tag + '[name="' + cssEscape(name) + '"]')
      const aria = el.getAttribute('aria-label')
      if (aria) add(tag + '[aria-label="' + cssEscape(aria) + '"]')
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim()
      if (text && text.length <= 40 && (tag === 'a' || tag === 'button' || tag === 'summary')) {
        out.push(tag + ':has-text("' + text.replace(/"/g, '') + '")')
      }
      add(pathSelector(el))
      return out.slice(0, 6)
    }

    function describe(target) {
      if (!target || !target.closest) return undefined
      const el = target.closest(INTERACTIVE) || target
      const tag = el.tagName.toLowerCase()
      let text = ''
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        const label = el.labels && el.labels[0] ? el.labels[0].innerText : ''
        const t = (el.type || '').toLowerCase()
        text = label || (t === 'button' || t === 'submit' ? el.value : '')
      } else {
        text = el.innerText || el.getAttribute('title') || ''
      }
      const kind = sensitiveKind(el)
      return {
        tag,
        role: el.getAttribute('role') || implicitRole(el),
        type: el.getAttribute('type') || '',
        text: String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80),
        ariaLabel: el.getAttribute('aria-label') || '',
        placeholder: el.getAttribute('placeholder') || '',
        name: el.getAttribute('name') || '',
        href: tag === 'a' ? el.href : '',
        autocomplete: el.getAttribute('autocomplete') || '',
        contentEditable: Boolean(el.isContentEditable),
        isSensitive: Boolean(kind),
        sensitiveKind: kind,
        selectors: buildSelectors(el)
      }
    }

    // Brief red outline so the user sees the click was captured
    function flashOutline(target) {
      try {
        const el = target.closest(INTERACTIVE) || target
        const r = el.getBoundingClientRect()
        if (!r.width || !r.height) return
        const box = document.createElement('div')
        box.style.cssText = 'position:fixed;left:' + (r.left - 3) + 'px;top:' + (r.top - 3) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 6) + 'px;border:2px solid #ff5c5c;border-radius:6px;box-shadow:0 0 12px rgba(255,92,92,0.6);pointer-events:none;z-index:2147483647;transition:opacity .35s;'
        document.documentElement.appendChild(box)
        setTimeout(() => { box.style.opacity = '0' }, 250)
        setTimeout(() => box.remove(), 650)
      } catch (_) {}
    }

    function editableTarget(target) {
      if (!target || !target.tagName) return null
      if (target.isContentEditable) {
        let node = target
        while (node.parentElement && node.parentElement.isContentEditable) node = node.parentElement
        return node
      }
      const tag = target.tagName.toLowerCase()
      if (tag === 'textarea') return target
      if (tag === 'input') {
        const t = (target.getAttribute('type') || 'text').toLowerCase()
        return ['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(t) ? null : target
      }
      return null
    }

    function flushInput(el) {
      if (!pendingInputs.has(el)) return
      clearTimeout(pendingInputs.get(el))
      pendingInputs.delete(el)
      const desc = describe(el)
      const raw = el.isContentEditable ? (el.innerText || '') : (el.value == null ? '' : el.value)
      const sensitive = Boolean(desc && desc.isSensitive)
      // A password travels separately from the event (main keeps it for the saved sign-in, out of
      // the event log the AI reads). One-time codes and card details are never sent at all.
      const secret = sensitive && desc.sensitiveKind === 'password' && !el.isContentEditable ? String(raw).slice(0, 500) : undefined
      send({ type: 'input', el: desc, value: sensitive ? '' : String(raw).slice(0, 2000), secret })
    }

    function flushAll() {
      Array.from(pendingInputs.keys()).forEach(flushInput)
    }

    const handlers = {
      pointerdown: (e) => { if (e.isTrusted && e.button === 0) send({ type: 'pre' }) },
      click: (e) => {
        if (!e.isTrusted) return
        flushAll()
        send({ type: 'click', el: describe(e.target) })
        flashOutline(e.target)
      },
      input: (e) => {
        if (!e.isTrusted) return
        const el = editableTarget(e.target)
        if (!el) return
        clearTimeout(pendingInputs.get(el))
        pendingInputs.set(el, setTimeout(() => flushInput(el), 600))
      },
      change: (e) => {
        if (!e.isTrusted) return
        const el = e.target
        if (el && el.tagName && el.tagName.toLowerCase() === 'select') {
          const opt = el.options[el.selectedIndex]
          send({ type: 'select', el: describe(el), value: opt ? (opt.text || opt.value) : el.value })
        } else if (editableTarget(el)) {
          flushInput(el)
        }
      },
      keydown: (e) => {
        if (!e.isTrusted) return
        if (e.key === 'Enter' || e.key === 'Escape') {
          const el = editableTarget(e.target)
          if (el) flushInput(el)
          send({ type: 'key', key: e.key, el: describe(e.target) })
        }
      },
      submit: (e) => {
        if (!e.isTrusted) return
        flushAll()
        send({ type: 'submit', el: describe(e.target) })
      },
      copy: (e) => { if (e.isTrusted) send({ type: 'copy', el: describe(e.target) }) },
      paste: (e) => { if (e.isTrusted) send({ type: 'paste', el: describe(e.target) }) }
    }

    function onScroll() {
      if (!sessionId) return
      if (scrollTimer === null) scrollStartY = window.scrollY
      clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => {
        const dy = window.scrollY - scrollStartY
        scrollTimer = null
        if (Math.abs(dy) > 40) send({ type: 'scroll', dy })
      }, 700)
    }

    let listening = false
    function arm(id) {
      sessionId = id || null
      if (sessionId && !listening) {
        Object.keys(handlers).forEach(type => document.addEventListener(type, handlers[type], true))
        window.addEventListener('scroll', onScroll, { passive: true, capture: true })
        window.addEventListener('pagehide', flushAll, true)
        listening = true
      } else if (!sessionId && listening) {
        Object.keys(handlers).forEach(type => document.removeEventListener(type, handlers[type], true))
        window.removeEventListener('scroll', onScroll, { capture: true })
        window.removeEventListener('pagehide', flushAll, true)
        pendingInputs.forEach(t => clearTimeout(t))
        pendingInputs.clear()
        listening = false
      }
    }

    ipcRenderer.on('teach:arm', (_, data) => arm(data && data.sessionId))
    ipcRenderer.on('teach:disarm', () => arm(null))
    ipcRenderer.invoke('teach:recorder-hello')
      .then(res => { if (res && res.sessionId) arm(res.sessionId) })
      .catch(() => {})
  })()
}