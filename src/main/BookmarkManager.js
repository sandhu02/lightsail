/**
 * Bookmarks (electron-store file "bookmarks.json" in userData).
 * Every change is broadcast as `bookmarks:changed` with the full list, so the
 * shell star, the Home rail and the Bookmarks screen all stay in sync.
 */

const Store = require('electron-store').default
const { broadcastToInternal } = require('./HistoryManager')

const MAX_BOOKMARKS = 500

function normalizeUrl(url) {
  try {
    const u = new URL(url)
    u.hash = ''
    return u.href
  } catch (_) {
    return String(url || '')
  }
}

class BookmarkManager {
  constructor() {
    this.store = new Store({ name: 'bookmarks', defaults: { items: [] } })
  }

  list() {
    const items = this.store.get('items')
    return Array.isArray(items) ? items : []
  }

  _write(items) {
    this.store.set('items', items)
    broadcastToInternal('bookmarks:changed', items)
    return items
  }

  find(url) {
    const key = normalizeUrl(url)
    return this.list().find(b => normalizeUrl(b.url) === key) || null
  }

  add({ url, title = '', favicon = '' } = {}) {
    if (!/^https?:\/\//i.test(url || '')) return { ok: false, error: 'Only web pages can be bookmarked.' }
    const existing = this.find(url)
    if (existing) return { ok: true, bookmark: existing, items: this.list() }
    const bookmark = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      url,
      title: String(title || '').slice(0, 300) || new URL(url).hostname.replace(/^www\./, ''),
      favicon: /^https?:\/\//i.test(favicon || '') ? favicon : '',
      createdAt: Date.now()
    }
    const items = [bookmark, ...this.list()].slice(0, MAX_BOOKMARKS)
    return { ok: true, bookmark, items: this._write(items) }
  }

  remove(id) {
    return { ok: true, items: this._write(this.list().filter(b => b.id !== id)) }
  }

  update(id, { title, url } = {}) {
    const items = this.list().map(b => {
      if (b.id !== id) return b
      const next = { ...b }
      if (typeof title === 'string' && title.trim()) next.title = title.trim().slice(0, 300)
      if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) next.url = url.trim()
      return next
    })
    return { ok: true, items: this._write(items) }
  }

  /** Star button: add the page if it isn't saved, otherwise remove it. */
  toggle({ url, title, favicon }) {
    const existing = this.find(url)
    if (existing) {
      this.remove(existing.id)
      return { ok: true, bookmarked: false, items: this.list() }
    }
    const res = this.add({ url, title, favicon })
    return { ...res, bookmarked: Boolean(res.ok) }
  }
}

module.exports = { BookmarkManager }
