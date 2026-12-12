/**
 * Local persistence for saved workflows (electron-store, file "workflows.json" in userData).
 */

const Store = require('electron-store').default
const { validateWorkflow } = require('./workflowSchema')
const { LIMITS } = require('./teachModeTypes')

class WorkflowStore {
  constructor() {
    this.store = new Store({
      name: 'workflows',
      defaults: { items: {} }
    })
  }

  _all() {
    const items = this.store.get('items')
    return items && typeof items === 'object' ? items : {}
  }

  _write(items) {
    this.store.set('items', items)
  }

  /** Summaries for the Tasks list (no step details). */
  list() {
    return Object.values(this._all())
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(w => ({
        id: w.id,
        name: w.name,
        description: w.description,
        source: w.source,
        startUrl: w.startUrl,
        siteHost: w.siteHost,
        stepCount: Array.isArray(w.steps) ? w.steps.length : 0,
        parameters: (w.parameters || []).map(p => ({ ...p, defaultValue: p.sensitive ? '' : p.defaultValue })),
        signIns: (w.signIns || []).map(s => ({ origin: s.origin, username: s.username })),
        stats: w.stats || { runCount: 0 },
        createdAt: w.createdAt,
        updatedAt: w.updatedAt
      }))
  }

  get(id) {
    return this._all()[id] || null
  }

  create(data) {
    const items = this._all()
    if (Object.keys(items).length >= LIMITS.MAX_SAVED_WORKFLOWS) {
      throw new Error(`You can save up to ${LIMITS.MAX_SAVED_WORKFLOWS} tasks. Delete some to add more.`)
    }
    const workflow = validateWorkflow({ ...data, id: undefined, stats: { runCount: 0 }, createdAt: undefined })
    items[workflow.id] = workflow
    this._write(items)
    return workflow
  }

  update(id, patch = {}) {
    const items = this._all()
    const existing = items[id]
    if (!existing) throw new Error('Task not found.')
    const next = validateWorkflow({
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      id: existing.id,
      createdAt: existing.createdAt
    })
    items[id] = next
    this._write(items)
    return next
  }

  /** Keeps only the sign-ins whose origin passes keep (the caller removes the keychain entries). */
  filterSignIns(id, keep) {
    const items = this._all()
    const w = items[id]
    if (!w) throw new Error('Task not found.')
    w.signIns = (w.signIns || []).filter(s => keep(s))
    this._write(items)
    return w
  }

  remove(id) {
    const items = this._all()
    if (!items[id]) return false
    delete items[id]
    this._write(items)
    return true
  }

  recordRun(id, status) {
    const items = this._all()
    const w = items[id]
    if (!w) return null
    w.stats = {
      ...(w.stats || {}),
      runCount: ((w.stats && w.stats.runCount) || 0) + 1,
      lastRunAt: Date.now(),
      lastRunStatus: status
    }
    this._write(items)
    return w
  }
}

module.exports = { WorkflowStore }
