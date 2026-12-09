/**
 * History index worker — runs in an Electron utility process so embedding,
 * disk writes and scoring never block the browser.
 *
 * One document per page (or search, or download):
 *   head   = title + URL words (or the search query / file name)
 *   chunks = the page's description + readable text, split into ~900-character passages
 * Every head and chunk gets a 384-dimension embedding from a local model
 * (all-MiniLM-L6-v2, quantized), stored as int8 with a per-vector scale.
 *
 * Retrieval is hybrid: cosine similarity to the question + BM25 over the same text.
 * Nothing here talks to an AI provider; the model files are downloaded once from
 * the Hugging Face hub into userData/models (or read from assets/models).
 *
 * argv: dataDir modelDir bundledModelDir embeddings(on|off)
 */

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const [, , DATA_DIR, MODEL_DIR, BUNDLED_MODEL_DIR = '', EMBEDDINGS = 'on'] = process.argv

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2'
const DIMS = 384
const FORMAT = 1
const SHARD_COUNT = 16
const TEXT_LIMIT = 8000            // readable text kept per page
const DESCRIPTION_LIMIT = 600
const CHUNK_TARGET = 900           // characters per passage (~200 tokens)
const MAX_CONTENT_DOCS = 3000      // pages whose text is kept; older captures lose their text first
const BATCH = 8
const SAVE_DELAY_MS = 2500
const MODEL_WAIT_MS = 8000         // a search waits this long for a model that is still loading
const MODEL_RETRY_MS = 5 * 60 * 1000

// Similarity needed for a document to count as a match without a keyword hit (MiniLM cosine:
// related pages score ~0.3–0.7, unrelated ones stay under ~0.22). A weaker match still counts
// when it is close to the best match for this question.
const STRONG_MATCH = 0.33
const WEAK_MATCH = 0.25
const RELATIVE_MATCH = 0.85

const parentPort = process.parentPort
const log = (...args) => console.log('[historyIndex]', ...args)

// ── Store ───────────────────────────────────────────────────

const docs = new Map()      // key → doc
const dirtyShards = new Set()
let saveTimer = null

function shardOf(doc) {
  if (doc._shard === undefined) doc._shard = crypto.createHash('md5').update(doc.key).digest()[0] % SHARD_COUNT
  return doc._shard
}

function shardFile(i) {
  return path.join(DATA_DIR, `pages-${String(i).padStart(2, '0')}.json`)
}

function encodeVec(v) {
  if (!v) return null
  return { q: Buffer.from(v.q.buffer, v.q.byteOffset, v.q.byteLength).toString('base64'), s: v.s }
}

function decodeVec(raw) {
  if (!raw || typeof raw.q !== 'string') return null
  const buf = Buffer.from(raw.q, 'base64')
  if (buf.length !== DIMS) return null
  return { q: new Int8Array(buf.buffer, buf.byteOffset, DIMS).slice(), s: Number(raw.s) || 0 }
}

function str(value, limit = 2000) {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function newDoc(key, kind = 'page') {
  return {
    key, kind, url: '', title: '', host: '', query: '', engine: '', file: '',
    description: '', text: '', capturedAt: 0, updatedAt: Date.now(),
    headText: '', head: null, chunks: []
  }
}

function serialize(doc) {
  return {
    key: doc.key, kind: doc.kind, url: doc.url, title: doc.title, host: doc.host,
    query: doc.query, engine: doc.engine, file: doc.file,
    description: doc.description, text: doc.text, capturedAt: doc.capturedAt, updatedAt: doc.updatedAt,
    headText: doc.headText, head: encodeVec(doc.head),
    chunks: doc.chunks.map(c => ({ s: c.s, e: c.e, v: encodeVec(c.v) }))
  }
}

function load() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  for (let i = 0; i < SHARD_COUNT; i++) {
    let data = null
    try { data = JSON.parse(fs.readFileSync(shardFile(i), 'utf8')) } catch (_) { continue }
    if (!data || data.format !== FORMAT || !Array.isArray(data.docs)) continue
    const sameModel = data.model === MODEL_ID   // vectors from another model are re-embedded
    for (const raw of data.docs) {
      if (!raw || typeof raw.key !== 'string') continue
      const doc = newDoc(raw.key, str(raw.kind, 20) || 'page')
      for (const field of ['url', 'title', 'host', 'query', 'engine', 'file', 'description', 'text', 'headText']) {
        doc[field] = str(raw[field], field === 'text' ? TEXT_LIMIT : 2000)
      }
      doc.capturedAt = Number(raw.capturedAt) || 0
      doc.updatedAt = Number(raw.updatedAt) || 0
      doc.head = sameModel ? decodeVec(raw.head) : null
      const fullLength = fullText(doc).length
      doc.chunks = (Array.isArray(raw.chunks) ? raw.chunks : [])
        .map(c => ({ s: c.s | 0, e: c.e | 0, v: sameModel ? decodeVec(c.v) : null }))
        .filter(c => c.s >= 0 && c.e > c.s && c.e <= fullLength)
      docs.set(doc.key, doc)
    }
  }
}

function markDirty(doc) {
  dirtyShards.add(shardOf(doc))
  scheduleSave()
}

function scheduleSave() {
  if (saveTimer) return
  saveTimer = setTimeout(() => { saveTimer = null; saveNow() }, SAVE_DELAY_MS)
}

function writeAtomic(file, content) {
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, content)
  fs.renameSync(tmp, file)
}

function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  if (!dirtyShards.size) return
  const groups = new Map([...dirtyShards].map(i => [i, []]))
  dirtyShards.clear()
  for (const doc of docs.values()) groups.get(shardOf(doc))?.push(serialize(doc))
  for (const [i, list] of groups) {
    try {
      if (list.length) writeAtomic(shardFile(i), JSON.stringify({ format: FORMAT, model: MODEL_ID, dims: DIMS, docs: list }))
      else fs.rmSync(shardFile(i), { force: true })
    } catch (err) {
      log('save failed:', err.message)
      dirtyShards.add(i)
    }
  }
}

// ── Document text ───────────────────────────────────────────

function urlWords(url) {
  try {
    const u = new URL(url)
    let pathname = u.pathname
    try { pathname = decodeURIComponent(pathname) } catch (_) {}
    const words = pathname.split(/[/\-_.+=,]+/)
      .filter(w => w.length > 1 && !/^\d+$/.test(w) && !/^[0-9a-f-]{12,}$/i.test(w) && !/^(html?|php|aspx?)$/i.test(w))
      .slice(0, 12)
    return `${u.hostname.replace(/^www\./, '')} ${words.join(' ')}`.trim()
  } catch (_) {
    return ''
  }
}

function buildHeadText(doc) {
  if (doc.kind === 'search') return `Searched ${doc.engine || 'the web'} for: ${doc.query || doc.title}`
  if (doc.kind === 'download') return `Downloaded file ${doc.file || doc.title}${doc.host ? ` from ${doc.host}` : ''}`
  return [doc.title, urlWords(doc.url)].filter(Boolean).join(' — ')
}

function fullText(doc) {
  return doc.description && doc.text ? `${doc.description}\n\n${doc.text}` : (doc.description || doc.text || '')
}

function lowerHead(doc) {
  if (doc._lowerHead === undefined) doc._lowerHead = doc.headText.toLowerCase()
  return doc._lowerHead
}

function lowerFull(doc) {
  if (doc._lowerFull === undefined) doc._lowerFull = fullText(doc).toLowerCase()
  return doc._lowerFull
}

function invalidateText(doc) {
  delete doc._lowerHead
  delete doc._lowerFull
}

/** Split into passages of about CHUNK_TARGET characters, cutting at paragraph or sentence ends. */
function chunkRanges(text) {
  const ranges = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_TARGET)
    if (end < text.length) {
      const minCut = start + Math.floor(CHUNK_TARGET * 0.6)
      const window = text.slice(minCut, end)
      let cut = window.lastIndexOf('\n')
      if (cut === -1) cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '))
      if (cut === -1) cut = window.lastIndexOf(' ')
      if (cut !== -1) end = minCut + cut + 1
    }
    if (text.slice(start, end).trim().length >= 40 || !ranges.length) ranges.push({ s: start, e: end, v: null })
    start = end
  }
  return ranges
}

function cleanText(value, limit) {
  return str(value, limit * 2).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit)
}

function applyMeta(doc, item) {
  let changed = false
  const set = (field, value) => {
    if (value !== undefined && value !== null && doc[field] !== value) { doc[field] = value; changed = true }
  }
  if (['page', 'search', 'download'].includes(item.kind)) set('kind', item.kind)
  // Only fields the caller sent: a capture must not wipe a search's query
  for (const [field, limit] of [['url', 2000], ['host', 200], ['query', 500], ['engine', 50], ['file', 500]]) {
    if (item[field] !== undefined) set(field, str(item[field], limit))
  }
  if (item.title) set('title', str(item.title, 500))
  const headText = buildHeadText(doc)
  if (headText !== doc.headText) {
    doc.headText = headText
    doc.head = null
    invalidateText(doc)
    changed = true
  }
  if (changed) markDirty(doc)
}

function enforceContentCap() {
  const withText = [...docs.values()].filter(d => d.text || d.description)
  if (withText.length <= MAX_CONTENT_DOCS) return
  withText.sort((a, b) => a.capturedAt - b.capturedAt)
  for (const doc of withText.slice(0, withText.length - MAX_CONTENT_DOCS)) dropText(doc)
}

function dropText(doc) {
  if (!doc.text && !doc.description && !doc.chunks.length) return
  doc.text = ''
  doc.description = ''
  doc.chunks = []
  doc.capturedAt = 0
  invalidateText(doc)
  markDirty(doc)
}

// ── Embeddings ──────────────────────────────────────────────

let extractor = null
let modelState = EMBEDDINGS === 'off' ? 'off' : 'idle'   // idle | loading | ready | unavailable | off
let modelError = ''
let retryAt = 0
let loading = null

function ensureModel() {
  if (extractor) return Promise.resolve(true)
  if (modelState === 'off') return Promise.resolve(false)
  if (modelState === 'unavailable' && Date.now() < retryAt) return Promise.resolve(false)
  if (!loading) {
    modelState = 'loading'
    loading = (async () => {
      const { pipeline, env } = require('@huggingface/transformers')
      env.cacheDir = MODEL_DIR
      if (BUNDLED_MODEL_DIR && fs.existsSync(path.join(BUNDLED_MODEL_DIR, MODEL_ID))) env.localModelPath = BUNDLED_MODEL_DIR
      extractor = await pipeline('feature-extraction', MODEL_ID, {
        dtype: 'q8',
        session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 }   // leave CPU for the browser
      })
      modelState = 'ready'
      modelError = ''
      log('embedding model ready')
      return true
    })().catch(err => {
      modelState = 'unavailable'
      modelError = String(err?.message || err).slice(0, 200)
      retryAt = Date.now() + MODEL_RETRY_MS
      log('embedding model unavailable:', modelError)
      return false
    }).finally(() => { loading = null })
  }
  return loading
}

// One inference at a time; searches slot in between background batches
let gate = Promise.resolve()
function exclusive(fn) {
  const run = gate.then(fn, fn)
  gate = run.catch(() => {})
  return run
}

function embed(texts) {
  return exclusive(async () => {
    const out = await extractor(texts, { pooling: 'mean', normalize: true })
    const data = out.data
    const vectors = texts.map((_, i) => data.slice(i * DIMS, (i + 1) * DIMS))
    out.dispose?.()
    return vectors
  })
}

function quantize(v) {
  let max = 0
  for (let i = 0; i < DIMS; i++) max = Math.max(max, Math.abs(v[i]))
  const s = max || 1
  const q = new Int8Array(DIMS)
  for (let i = 0; i < DIMS; i++) q[i] = Math.round((v[i] / s) * 127)
  return { q, s }
}

/** Cosine similarity of a stored (quantized, normalized) vector and a float query vector. */
function similarity(vec, query) {
  let sum = 0
  const q = vec.q
  for (let i = 0; i < DIMS; i++) sum += q[i] * query[i]
  return (sum * vec.s) / 127
}

function collectBatch() {
  const items = []
  const ordered = [...docs.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  for (const doc of ordered) {
    const headText = doc.headText
    if (!doc.head && headText) {
      items.push({ text: headText, assign: v => { if (docs.get(doc.key) === doc && doc.headText === headText) { doc.head = v; markDirty(doc) } } })
    }
    if (items.length < BATCH && doc.chunks.length) {
      const list = doc.chunks
      const full = fullText(doc)
      for (const chunk of list) {
        if (chunk.v) continue
        items.push({ text: full.slice(chunk.s, chunk.e), assign: v => { if (docs.get(doc.key) === doc && doc.chunks === list) { chunk.v = v; markDirty(doc) } } })
        if (items.length >= BATCH) break
      }
    }
    if (items.length >= BATCH) break
  }
  return items
}

let pumping = false
let pumpQueued = false

function schedulePump() {
  if (pumping || pumpQueued || modelState === 'off') return
  pumpQueued = true
  setTimeout(() => { pumpQueued = false; pump() }, 200)
}

async function pump() {
  if (pumping) return
  pumping = true
  try {
    for (;;) {
      const batch = collectBatch()
      if (!batch.length) break
      if (!(await ensureModel())) break
      const vectors = await embed(batch.map(item => item.text))
      batch.forEach((item, i) => item.assign(quantize(vectors[i])))
      await new Promise(resolve => setImmediate(resolve))
    }
  } catch (err) {
    log('embedding failed:', err.message)
  } finally {
    pumping = false
  }
}

// ── Retrieval ───────────────────────────────────────────────

function normalizeTerms(terms) {
  const out = new Set()
  for (const raw of Array.isArray(terms) ? terms : []) {
    const term = String(raw || '').toLowerCase().trim()
    if (term.length >= 2) out.add(term)
    if (out.size >= 24) break
  }
  return [...out]
}

function occurrences(haystack, term) {
  let count = 0
  let i = 0
  while ((i = haystack.indexOf(term, i)) !== -1) {
    count++
    i += term.length
    if (count >= 25) break
  }
  return count
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function search({ query = '', terms = [], keys = null, maxDocs = 400, maxPassages = 8, perDoc = 2 } = {}) {
  const candidates = Array.isArray(keys) ? keys.map(k => docs.get(k)).filter(Boolean) : [...docs.values()]

  let queryVec = null
  if (query && modelState !== 'off') {
    const ready = await Promise.race([ensureModel(), sleep(MODEL_WAIT_MS).then(() => false)])
    if (ready) queryVec = (await embed([String(query).slice(0, 1000)]))[0]
  }

  // Units: each document's head, then its passages
  const units = []
  for (const doc of candidates) {
    units.push({ doc, chunk: -1, text: lowerHead(doc), vec: doc.head })
    if (doc.chunks.length) {
      const full = lowerFull(doc)
      doc.chunks.forEach((c, i) => units.push({ doc, chunk: i, text: full.slice(c.s, c.e), vec: c.v }))
    }
  }

  // BM25 over the same units
  const termList = normalizeTerms(terms)
  const df = new Array(termList.length).fill(0)
  let totalLength = 0
  for (const unit of units) {
    unit.tf = termList.map((t, j) => {
      const n = occurrences(unit.text, t)
      if (n) df[j]++
      return n
    })
    totalLength += unit.text.length
  }
  const avgLength = units.length ? totalLength / units.length : 1
  const idf = df.map(n => Math.log(1 + (units.length - n + 0.5) / (n + 0.5)))
  let maxLex = 0
  for (const unit of units) {
    let lex = 0
    const norm = 1.2 * (0.4 + 0.6 * (unit.text.length / avgLength))
    unit.tf.forEach((tf, j) => { if (tf) lex += idf[j] * (tf * 2.2) / (tf + norm) })
    unit.lex = lex
    if (lex > maxLex) maxLex = lex
  }

  // Combine
  let bestSim = -1
  for (const unit of units) {
    unit.sim = queryVec && unit.vec ? similarity(unit.vec, queryVec) : null
    if (unit.sim !== null && unit.sim > bestSim) bestSim = unit.sim
  }
  const simThreshold = Math.min(STRONG_MATCH, Math.max(WEAK_MATCH, bestSim * RELATIVE_MATCH))

  const byDoc = new Map()
  for (const unit of units) {
    const sim = unit.sim
    const lexN = maxLex > 0 ? unit.lex / maxLex : 0
    const semN = sim === null ? 0 : Math.min(1, Math.max(0, (sim - 0.12) / 0.48))
    unit.score = sim === null ? lexN * 0.75 : 0.7 * semN + 0.3 * lexN
    unit.matched = (sim !== null && sim >= simThreshold) ||
      (unit.lex > 0 && lexN >= (unit.chunk === -1 ? 0.2 : 0.25))

    let entry = byDoc.get(unit.doc.key)
    if (!entry) {
      entry = { doc: unit.doc, score: 0, sim: null, matched: false, hits: 0, units: [] }
      byDoc.set(unit.doc.key, entry)
    }
    entry.units.push(unit)
    if (unit.score > entry.score) entry.score = unit.score
    if (sim !== null && (entry.sim === null || sim > entry.sim)) entry.sim = sim
    if (unit.matched) { entry.matched = true; entry.hits++ }
  }

  const matched = [...byDoc.values()].filter(e => e.matched)
  for (const entry of matched) entry.score += 0.04 * Math.min(entry.hits - 1, 3)
  matched.sort((a, b) => b.score - a.score)

  const passages = []
  const perDocCount = new Map()
  const chunkUnits = matched.flatMap(e => e.units.filter(u => u.chunk !== -1 && u.score > 0.15))
  chunkUnits.sort((a, b) => b.score - a.score)
  for (const unit of chunkUnits) {
    if (passages.length >= maxPassages) break
    const used = perDocCount.get(unit.doc.key) || 0
    if (used >= perDoc) continue
    perDocCount.set(unit.doc.key, used + 1)
    const c = unit.doc.chunks[unit.chunk]
    passages.push({
      key: unit.doc.key,
      chunk: unit.chunk,
      text: fullText(unit.doc).slice(c.s, c.e).trim(),
      score: round(unit.score)
    })
  }

  return {
    semantic: Boolean(queryVec),
    model: modelState,
    docs: matched.slice(0, maxDocs).map(e => ({
      key: e.doc.key,
      score: round(e.score),
      sim: e.sim === null ? null : round(e.sim),
      hasContent: e.doc.chunks.length > 0
    })),
    passages
  }
}

function round(n) {
  return Math.round(n * 1000) / 1000
}

function getDocs({ keys = [], chars = 1500 } = {}) {
  const limit = Math.max(0, Math.min(Number(chars) || 0, TEXT_LIMIT))
  return keys.map(key => docs.get(key)).filter(Boolean).map(doc => ({
    key: doc.key,
    title: doc.title,
    url: doc.url,
    hasContent: doc.chunks.length > 0,
    excerpt: limit ? fullText(doc).slice(0, limit) : ''
  }))
}

function stats() {
  let pages = 0
  let withContent = 0
  let chunks = 0
  let embedded = 0
  let pending = 0
  for (const doc of docs.values()) {
    if (doc.kind !== 'download') pages++
    if (doc.chunks.length) withContent++
    chunks += doc.chunks.length
    for (const v of [doc.head, ...doc.chunks.map(c => c.v)]) {
      if (v) embedded++
      else pending++
    }
  }
  return { docs: docs.size, pages, withContent, chunks, embedded, pending, model: modelState, modelError }
}

// ── Messages from the main process ─────────────────────────

const handlers = {
  sync({ items = [] }) {
    const seen = new Set()
    for (const item of items) {
      if (!item || typeof item.key !== 'string') continue
      seen.add(item.key)
      let doc = docs.get(item.key)
      if (!doc) {
        doc = newDoc(item.key, item.kind)
        docs.set(item.key, doc)
      }
      applyMeta(doc, item)
    }
    // History the user removed (or that aged out) leaves the index too
    for (const [key, doc] of docs) {
      if (!seen.has(key)) {
        docs.delete(key)
        dirtyShards.add(shardOf(doc))
      }
    }
    scheduleSave()
    schedulePump()
    return stats()
  },

  capture({ key, url, title, description, text }) {
    if (typeof key !== 'string') return null
    let doc = docs.get(key)
    if (!doc) {
      doc = newDoc(key, 'page')
      docs.set(key, doc)
    }
    applyMeta(doc, { url, title })
    const desc = cleanText(description, DESCRIPTION_LIMIT)
    const body = cleanText(text, TEXT_LIMIT)
    if (!desc && body.length < 80) return null              // nothing worth keeping
    if (desc === doc.description && body === doc.text) return null
    doc.description = desc
    doc.text = body
    doc.capturedAt = Date.now()
    doc.updatedAt = doc.capturedAt
    invalidateText(doc)
    doc.chunks = chunkRanges(fullText(doc))
    markDirty(doc)
    enforceContentCap()
    schedulePump()
    return null
  },

  dropContent() {
    for (const doc of docs.values()) dropText(doc)
    return stats()
  },

  clear({ kinds = null } = {}) {
    for (const [key, doc] of docs) {
      if (!kinds || kinds.includes(doc.kind)) {
        docs.delete(key)
        dirtyShards.add(shardOf(doc))
      }
    }
    saveNow()
    return stats()
  },

  search: search,
  docs: getDocs,
  stats,

  flush() {
    saveNow()
    return true
  }
}

parentPort.on('message', async (event) => {
  const msg = event.data || {}
  const handler = handlers[msg.type]
  try {
    if (!handler) throw new Error(`Unknown request: ${msg.type}`)
    const result = await handler(msg.payload || {})
    if (msg.id) parentPort.postMessage({ id: msg.id, ok: true, result })
  } catch (err) {
    if (msg.id) parentPort.postMessage({ id: msg.id, ok: false, error: String(err?.message || err) })
    else log(`${msg.type} failed:`, err?.message || err)
  }
})

try {
  load()
  log(`loaded ${docs.size} documents`)
} catch (err) {
  log('load failed:', err.message)
}
schedulePump()
parentPort.postMessage({ type: 'ready' })
