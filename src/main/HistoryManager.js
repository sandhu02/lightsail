/**
 * Persistent browsing + search history (electron-store file "history.json" in userData).
 *
 * One entry per page visit. Search-engine result pages also carry the extracted
 * query so the History screen (and the smart search) can answer "what did I search".
 * Ghost tabs and internal (file://) pages are never recorded.
 */

const Store = require('electron-store').default
const { webContents: allWebContents } = require('electron')

const MAX_ENTRIES = 5000
// A revisit of the same URL from the same tab within this window updates the entry instead of adding one
const REVISIT_MERGE_MS = 30 * 60 * 1000

// host pattern → query-string parameter that holds the search terms
const SEARCH_ENGINES = [
  { name: 'Google', host: /(^|\.)google\.[a-z.]+$/, path: /^\/search/, param: 'q' },
  { name: 'Bing', host: /(^|\.)bing\.com$/, path: /^\/search/, param: 'q' },
  { name: 'DuckDuckGo', host: /(^|\.)duckduckgo\.com$/, path: /^\/$|^\/html/, param: 'q' },
  { name: 'Yahoo', host: /(^|\.)search\.yahoo\.com$/, path: /^\/search/, param: 'p' },
  { name: 'YouTube', host: /(^|\.)youtube\.com$/, path: /^\/results/, param: 'search_query' },
  { name: 'Wikipedia', host: /(^|\.)wikipedia\.org$/, path: /^\/w\/index\.php/, param: 'search' },
  { name: 'Amazon', host: /(^|\.)amazon\.[a-z.]+$/, path: /^\/s$/, param: 'k' },
  { name: 'GitHub', host: /(^|\.)github\.com$/, path: /^\/search/, param: 'q' },
  { name: 'Reddit', host: /(^|\.)reddit\.com$/, path: /^\/search/, param: 'q' }
]

function parseSearch(url) {
  try {
    const u = new URL(url)
    for (const engine of SEARCH_ENGINES) {
      if (engine.host.test(u.hostname) && engine.path.test(u.pathname)) {
        const query = (u.searchParams.get(engine.param) || '').trim()
        if (query) return { engine: engine.name, query }
      }
    }
  } catch (_) {}
  return null
}

function stripHash(url) {
  const i = url.indexOf('#')
  return i === -1 ? url : url.slice(0, i)
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch (_) { return '' }
}

class HistoryManager {
  constructor() {
    this.store = new Store({ name: 'history', defaults: { entries: [] } })
    const saved = this.store.get('entries')
    this.entries = Array.isArray(saved) ? saved : []   // newest first
    this.lastByTab = new Map()                         // webContents id → entry id
    this._saveTimer = null
    this._notifyTimer = null
    this._listeners = new Set()
  }

  /** Main-process listeners (the history index); called after the debounced change ping. */
  onChange(listener) {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  /** Called on every main-frame navigation of a tab. */
  recordVisit({ webContentsId, url, title = '' }) {
    if (!/^https?:\/\//i.test(url || '')) return

    const now = Date.now()
    const lastId = this.lastByTab.get(webContentsId)
    const last = lastId ? this.entries.find(e => e.id === lastId) : null
    if (last && stripHash(last.url) === stripHash(url) && now - last.timestamp < REVISIT_MERGE_MS) {
      last.timestamp = now
      if (title) last.title = title
      this._changed()
      return
    }

    const search = parseSearch(url)
    const entry = {
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      type: search ? 'search' : 'visit',
      url,
      title: title || '',
      host: hostOf(url),
      timestamp: now
    }
    if (search) {
      entry.query = search.query
      entry.engine = search.engine
    }

    this.entries.unshift(entry)
    if (this.entries.length > MAX_ENTRIES) this.entries.length = MAX_ENTRIES
    this.lastByTab.set(webContentsId, entry.id)
    this._changed()
  }

  /** Page titles usually arrive after did-navigate — attach them to the tab's latest entry. */
  updateTitle({ webContentsId, url, title }) {
    const lastId = this.lastByTab.get(webContentsId)
    const last = lastId ? this.entries.find(e => e.id === lastId) : null
    if (!last || !title || stripHash(last.url) !== stripHash(url || '')) return
    if (last.title === title) return
    last.title = title
    this._changed()
  }

  forgetTab(webContentsId) {
    this.lastByTab.delete(webContentsId)
  }

  list({ type = 'all', limit = 500, before = null } = {}) {
    let items = this.entries
    if (type === 'search') items = items.filter(e => e.type === 'search')
    else if (type === 'visit') items = items.filter(e => e.type === 'visit')
    if (before) items = items.filter(e => e.timestamp < before)
    return items.slice(0, Math.max(1, Math.min(MAX_ENTRIES, limit)))
  }

  all() {
    return this.entries
  }

  remove(id) {
    const before = this.entries.length
    this.entries = this.entries.filter(e => e.id !== id)
    if (this.entries.length !== before) this._changed()
    return { ok: true }
  }

  clear() {
    this.entries = []
    this.lastByTab.clear()
    this._changed(true)
    return { ok: true }
  }

  _changed(immediate = false) {
    clearTimeout(this._saveTimer)
    if (immediate) this.store.set('entries', this.entries)
    else this._saveTimer = setTimeout(() => this.store.set('entries', this.entries), 1500)

    clearTimeout(this._notifyTimer)
    this._notifyTimer = setTimeout(() => {
      broadcastToInternal('history:changed', {})
      for (const listener of this._listeners) {
        try { listener() } catch (err) { console.warn('[history] Listener failed:', err.message) }
      }
    }, 400)
  }

  flush() {
    clearTimeout(this._saveTimer)
    this.store.set('entries', this.entries)
  }
}

/** Send an event to every LightSail-owned document (the shells and internal tab pages). */
function broadcastToInternal(channel, data) {
  for (const wc of allWebContents.getAllWebContents()) {
    try {
      if (!wc.isDestroyed() && wc.getURL().startsWith('file://')) wc.send(channel, data)
    } catch (_) {}
  }
}

module.exports = { HistoryManager, parseSearch, broadcastToInternal }
