/**
 * Main-process side of the local history index (RAG store for Smart History).
 *
 * The heavy work lives in historyIndexWorker.js (an Electron utility process):
 * page text, embeddings and retrieval. This class starts it lazily, restarts it
 * after a crash, keeps it in step with history + downloads, and holds the
 * "remember page text" setting.
 */

const { app, utilityProcess } = require('electron')
const path = require('node:path')
const Store = require('electron-store').default
const { pageKey, downloadKey, isSensitivePage } = require('./pageKeys')
const { parseSearch } = require('../../../HistoryManager')

const WORKER_PATH = path.join(__dirname, 'historyIndexWorker.js')
const SYNC_DELAY_MS = 3000
const REQUEST_TIMEOUT_MS = 30000
const MAX_RESTARTS = 3
const RESTART_WINDOW_MS = 10 * 60 * 1000

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch (_) { return '' }
}

class HistoryIndex {
  constructor({ history, downloads, dataDir, modelDir, bundledModelDir, embeddings = 'on' } = {}) {
    this.history = history
    this.downloads = downloads
    const userData = app.getPath('userData')
    this.dataDir = dataDir || path.join(userData, 'history-index')
    this.modelDir = modelDir || path.join(userData, 'models')
    this.bundledModelDir = bundledModelDir ?? path.join(__dirname, '../../../../../assets/models')
    this.embeddings = embeddings
    this.settings = new Store({ name: 'history-index-settings', defaults: { capturePageContent: true } })

    this.child = null
    this.ready = null
    this.pending = new Map()
    this.nextId = 1
    this.restarts = []
    this.disabled = false
    this.stopping = false
    this._syncTimer = null

    history?.onChange?.(() => this.scheduleSync())
  }

  // ── Worker lifecycle ──────────────────────────────────────

  start() {
    if (this.disabled || this.stopping) return Promise.resolve(false)
    if (this.child) return this.ready

    let child
    try {
      child = utilityProcess.fork(WORKER_PATH, [this.dataDir, this.modelDir, this.bundledModelDir, this.embeddings], {
        serviceName: 'LightSail History Index',
        stdio: 'pipe'
      })
    } catch (err) {
      console.warn('[historyIndex] Could not start the index process:', err.message)
      this.disabled = true
      return Promise.resolve(false)
    }

    this.child = child
    child.stdout?.on('data', data => process.stdout.write(data))
    child.stderr?.on('data', data => process.stderr.write(data))

    this.ready = new Promise(resolve => {
      child.on('message', msg => {
        if (msg?.type === 'ready') resolve(true)
        else this._onReply(msg)
      })
      child.once('exit', () => resolve(false))
    })
    child.once('exit', code => this._onExit(child, code))
    this.ready.then(ok => { if (ok) this.syncNow() })
    return this.ready
  }

  _onReply(msg) {
    const entry = msg && this.pending.get(msg.id)
    if (!entry) return
    this.pending.delete(msg.id)
    clearTimeout(entry.timer)
    if (msg.ok) entry.resolve(msg.result)
    else entry.reject(new Error(msg.error || 'History index request failed'))
  }

  _onExit(child, code) {
    if (this.child !== child) return
    this.child = null
    this.ready = null
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('History index stopped'))
    }
    this.pending.clear()
    if (this.stopping) return

    const now = Date.now()
    this.restarts = this.restarts.filter(t => now - t < RESTART_WINDOW_MS)
    if (this.restarts.length >= MAX_RESTARTS) {
      console.warn('[historyIndex] Index process keeps exiting; semantic history search is off for this session.')
      this.disabled = true
      return
    }
    this.restarts.push(now)
    console.warn(`[historyIndex] Index process exited (${code}); restarting.`)
    setTimeout(() => this.start(), 2000)
  }

  async _request(type, payload = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (!(await this.start()) || !this.child) throw new Error('History index is unavailable')
    const child = this.child
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('History index timed out'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.postMessage({ id, type, payload })
    })
  }

  _post(type, payload) {
    this.start().then(ok => {
      if (ok && this.child) this.child.postMessage({ type, payload })
    }).catch(() => {})
  }

  async stop() {
    if (this.stopping) return
    clearTimeout(this._syncTimer)
    try {
      if (this.child) await this._request('flush', {}, 2000)
    } catch (_) {}
    this.stopping = true
    try { this.child?.kill() } catch (_) {}
  }

  // ── Keeping the index in step with history ────────────────

  _syncItems() {
    const items = []
    const seen = new Set()
    for (const entry of this.history?.all?.() || []) {          // newest first: the latest title wins
      const key = pageKey(entry.url)
      if (!key || seen.has(key)) continue
      seen.add(key)
      items.push(entry.type === 'search'
        ? { key, kind: 'search', url: entry.url, title: entry.title || '', query: entry.query || '', engine: entry.engine || '' }
        : { key, kind: 'page', url: entry.url, title: entry.title || '', host: entry.host || '' })
    }
    for (const d of this.downloads?.getHistory?.() || []) {
      if (!d) continue
      const key = downloadKey(d.id)
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ key, kind: 'download', url: d.url || '', title: d.file || '', file: d.file || '', host: hostOf(d.url || '') })
    }
    return items
  }

  scheduleSync() {
    clearTimeout(this._syncTimer)
    this._syncTimer = setTimeout(() => this.syncNow(), SYNC_DELAY_MS)
  }

  async syncNow() {
    clearTimeout(this._syncTimer)
    try {
      return await this._request('sync', { items: this._syncItems() })
    } catch (err) {
      return null
    }
  }

  // ── Page text ─────────────────────────────────────────────

  get capturePageContent() {
    return Boolean(this.settings.get('capturePageContent'))
  }

  /** Search result pages, sign-in, mail and payment pages keep only their title and URL. */
  shouldCapture(url) {
    return this.capturePageContent && !this.disabled && !this.stopping &&
      Boolean(pageKey(url)) && !isSensitivePage(url) && !parseSearch(url)
  }

  capture({ url, title, description, text }) {
    if (!this.shouldCapture(url)) return
    this._post('capture', { key: pageKey(url), url, title, description, text })
  }

  async setCapturePageContent(enabled) {
    this.settings.set('capturePageContent', Boolean(enabled))
    if (!enabled) {
      try { await this._request('dropContent') } catch (_) {}
    }
    return this.status()
  }

  // ── Queries ───────────────────────────────────────────────

  /** Hybrid retrieval over the given keys. Resolves null when the index can't answer. */
  async search(payload) {
    try {
      await this.syncNow()                      // downloads and very recent visits
      return await this._request('search', payload, 25000)
    } catch (err) {
      console.warn('[historyIndex] Search failed:', err.message)
      return null
    }
  }

  async getDocs(keys, chars = 1500) {
    try {
      return await this._request('docs', { keys, chars })
    } catch (_) {
      return []
    }
  }

  async clear(kinds = null) {
    try { return await this._request('clear', { kinds }) } catch (_) { return null }
  }

  async status() {
    const base = { capturePageContent: this.capturePageContent, available: !this.disabled }
    if (this.disabled) return base
    try {
      return { ...base, ...(await this._request('stats', {}, 5000)) }
    } catch (_) {
      return { ...base, available: false }
    }
  }
}

module.exports = { HistoryIndex, pageKey, downloadKey }
