// History screen: browsing, search and download history + AI smart search.
// Every string from the web (titles, URLs, file names) goes through textContent.

const listEl = document.getElementById('history-list')
const activeEl = document.getElementById('active-downloads')
const moreBtn = document.getElementById('more-btn')
const clearBtn = document.getElementById('clear-btn')
const segmentsEl = document.getElementById('segments')
const smartForm = document.getElementById('smart-form')
const smartInput = document.getElementById('smart-input')
const smartSubmit = document.getElementById('smart-submit')
const smartClear = document.getElementById('smart-clear')
const smartVoice = document.getElementById('smart-voice')
const smartExamples = document.getElementById('smart-examples')
const answerCard = document.getElementById('answer-card')
const answerQuestion = document.getElementById('answer-question')
const answerText = document.getElementById('answer-text')
const answerMeta = document.getElementById('answer-meta')

const KINDS = ['all', 'sites', 'searches', 'downloads']
const PAGE_SIZE = 150

const state = {
  kind: 'all',
  history: [],          // { id, type: visit|search, url, title, host, timestamp, query?, engine? }
  downloads: [],        // { id, file, url, size, status, timestamp, savePath }
  active: [],           // in-progress downloads
  filter: '',           // instant keyword filter
  smart: null,          // { question, results, ... } while an AI answer is shown
  shown: PAGE_SIZE
}

// ── Helpers ───────────────────────────────────────────────

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = text
  return node
}

const ICONS = {
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  file: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/><path d="M14 3v5h5"/></svg>',
  close: '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  folder: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>'
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function dayLabel(ts) {
  const d = new Date(ts)
  const today = new Date()
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  const opts = { weekday: 'long', month: 'short', day: 'numeric' }
  if (d.getFullYear() !== today.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString([], opts)
}

function formatBytes(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(1))} ${units[i]}`
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch (_) { return '' }
}

function openInNewTab(url) {
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank')
}

/** Unified record shape for rendering (matches the main-process smart search records). */
function toRecord(item, isDownload) {
  if (isDownload) {
    return { kind: 'download', id: String(item.id), title: item.file || '', file: item.file || '', url: item.url || '', size: item.size || '', savePath: item.savePath || '', timestamp: item.timestamp || 0 }
  }
  return { kind: item.type === 'search' ? 'search' : 'visit', ...item }
}

function recordsForKind(kind) {
  const visits = state.history.map(h => toRecord(h, false))
  const downloads = state.downloads.map(d => toRecord(d, true))
  if (kind === 'sites') return visits.filter(r => r.kind === 'visit')
  if (kind === 'searches') return visits.filter(r => r.kind === 'search')
  if (kind === 'downloads') return downloads
  return visits.concat(downloads).sort((a, b) => b.timestamp - a.timestamp)
}

function matchesFilter(record, filter) {
  if (!filter) return true
  const text = `${record.title} ${record.query || ''} ${record.file || ''} ${record.url}`.toLowerCase()
  return filter.split(/\s+/).every(word => text.includes(word))
}

// ── Rendering ─────────────────────────────────────────────

function renderRow(record, { removable }) {
  const row = el('div', `history-row kind-${record.kind}`)
  row.setAttribute('role', 'listitem')

  const icon = el('span', 'row-icon')
  if (record.kind === 'search') icon.innerHTML = ICONS.search
  else if (record.kind === 'download') icon.innerHTML = ICONS.file
  else window.lightSailTheme?.mountSiteIcon(icon, { url: record.url, label: record.host || record.title, size: 18 })

  const main = el('button', 'row-main')
  main.type = 'button'
  main.title = record.url
  let title = record.title || record.host || record.url
  let sub = record.host || hostOf(record.url)
  if (record.kind === 'search') {
    title = record.query
    sub = `Searched on ${record.engine || sub}`
  } else if (record.kind === 'download') {
    sub = [record.size, hostOf(record.url)].filter(Boolean).join(' · ')
  }
  main.append(el('span', 'row-title', title), el('span', 'row-sub', sub))
  main.addEventListener('click', () => openInNewTab(record.url))

  const time = el('span', 'row-time', formatTime(record.timestamp))
  const actions = el('span', 'row-actions')

  if (record.kind === 'download' && record.savePath && window.downloads?.showFile) {
    const show = el('button', 'icon-btn')
    show.type = 'button'
    show.title = 'Show in folder'
    show.setAttribute('aria-label', `Show ${record.file} in folder`)
    show.innerHTML = ICONS.folder
    show.addEventListener('click', () => window.downloads.showFile(record.savePath))
    actions.appendChild(show)
  }
  if (removable && record.kind !== 'download') {
    const del = el('button', 'icon-btn row-delete')
    del.type = 'button'
    del.title = 'Remove from history'
    del.setAttribute('aria-label', 'Remove from history')
    del.innerHTML = ICONS.close
    del.addEventListener('click', async () => {
      row.remove()
      state.history = state.history.filter(h => h.id !== record.id)
      if (state.smart) state.smart.results = state.smart.results.filter(r => r.id !== record.id)
      await window.lightSailHistory?.remove(record.id)
    })
    actions.appendChild(del)
  }

  row.append(icon, main, time, actions)
  return row
}

function renderGroups(records, { removable, emptyText }) {
  listEl.innerHTML = ''
  if (!records.length) {
    listEl.appendChild(el('div', 'empty-note', emptyText))
    moreBtn.hidden = true
    return
  }
  const visible = records.slice(0, state.shown)
  let currentLabel = null
  let group = null
  for (const record of visible) {
    const label = dayLabel(record.timestamp)
    if (label !== currentLabel) {
      currentLabel = label
      group = el('section', 'day-group')
      group.append(el('h2', 'day-label', label))
      const rows = el('div', 'day-rows')
      rows.setAttribute('role', 'list')
      group.appendChild(rows)
      listEl.appendChild(group)
    }
    group.lastChild.appendChild(renderRow(record, { removable }))
  }
  moreBtn.hidden = records.length <= state.shown
}

function renderActiveDownloads() {
  const show = (state.kind === 'downloads' || state.kind === 'all') && !state.smart && state.active.length > 0
  activeEl.hidden = !show
  activeEl.innerHTML = ''
  if (!show) return
  activeEl.append(el('h2', 'day-label', 'In progress'))
  const rows = el('div', 'day-rows')
  for (const d of state.active) {
    const row = el('div', 'history-row kind-download active-download')
    const icon = el('span', 'row-icon'); icon.innerHTML = ICONS.file
    const main = el('div', 'row-main')
    const pct = d.totalBytes > 0 ? Math.round((d.receivedBytes / d.totalBytes) * 100) : null
    const sizeText = d.totalBytes > 0 ? `${formatBytes(d.receivedBytes)} of ${formatBytes(d.totalBytes)}` : formatBytes(d.receivedBytes)
    main.append(el('span', 'row-title', d.fileName || 'Download'), el('span', 'row-sub', `${sizeText}${d.state === 'paused' ? ' · Paused' : ''}`))
    const bar = el('div', 'progress-bar')
    const fill = el('div', 'progress-fill')
    fill.style.width = `${pct ?? 0}%`
    if (pct === null) bar.classList.add('indeterminate')
    bar.appendChild(fill)
    main.appendChild(bar)

    const actions = el('span', 'row-actions visible')
    const toggle = el('button', 'btn small', d.state === 'paused' ? 'Resume' : 'Pause')
    toggle.type = 'button'
    toggle.addEventListener('click', () => (d.state === 'paused' ? window.downloads.resume(d.id) : window.downloads.pause(d.id)))
    const cancel = el('button', 'btn small', 'Cancel')
    cancel.type = 'button'
    cancel.addEventListener('click', () => window.downloads.cancel(d.id))
    actions.append(toggle, cancel)

    row.append(icon, main, el('span', 'row-time', pct === null ? '' : `${pct}%`), actions)
    rows.appendChild(row)
  }
  activeEl.appendChild(rows)
}

function renderAnswer() {
  const smart = state.smart
  answerCard.hidden = !smart
  segmentsEl.hidden = Boolean(smart)
  smartExamples.hidden = Boolean(smart) || Boolean(smartInput.value.trim())
  if (!smart) return
  answerQuestion.textContent = smart.question
  answerCard.classList.toggle('is-loading', Boolean(smart.loading))
  if (smart.loading) {
    answerText.textContent = 'Looking through your history…'
    answerMeta.textContent = ''
    return
  }
  answerText.textContent = (smart.answer || '').replace(/\*\*(.+?)\*\*/g, '$1')
  const bits = []
  if (smart.results) bits.push(`${smart.results.length} matching record${smart.results.length === 1 ? '' : 's'}`)
  if (smart.usedAi) bits.push('answered by AI from your local history')
  if (smart.notice) bits.push(smart.notice)
  if (smart.error) bits.push(smart.error)
  answerMeta.textContent = bits.join(' · ')
}

function render() {
  segmentsEl.querySelectorAll('.segment').forEach(btn => {
    const on = btn.dataset.kind === state.kind
    btn.classList.toggle('active', on)
    btn.setAttribute('aria-selected', String(on))
  })
  clearBtn.textContent = state.kind === 'downloads' ? 'Clear downloads' : 'Clear history'
  clearBtn.hidden = Boolean(state.smart)
  renderAnswer()
  renderActiveDownloads()

  if (state.smart) {
    if (state.smart.loading) { listEl.innerHTML = ''; moreBtn.hidden = true; return }
    renderGroups(state.smart.results || [], { removable: true, emptyText: 'No matching records.' })
    return
  }
  const records = recordsForKind(state.kind).filter(r => matchesFilter(r, state.filter))
  const emptyText = state.filter
    ? 'Nothing matches. Press Enter to ask AI instead.'
    : ({ all: 'No history yet. Pages you visit (outside Ghost Mode) show up here.', sites: 'No visited sites yet.', searches: 'No searches yet.', downloads: 'No downloads yet.' })[state.kind]
  renderGroups(records, { removable: true, emptyText })
}

// ── Data ──────────────────────────────────────────────────

async function loadHistory() {
  try {
    const res = await window.lightSailHistory?.list({ type: 'all', limit: 5000 })
    state.history = Array.isArray(res?.items) ? res.items : []
  } catch (err) {
    console.error('Failed to load history:', err)
  }
}

async function loadDownloads() {
  try {
    const [history, active] = await Promise.all([
      window.downloads?.getHistory?.() ?? [],
      window.downloads?.getActive?.() ?? []
    ])
    state.downloads = Array.isArray(history) ? history : []
    state.active = Array.isArray(active) ? active : []
  } catch (err) {
    console.error('Failed to load downloads:', err)
  }
}

// ── Navigation between segments (#downloads etc. deep links) ──

function kindFromHash() {
  const hash = location.hash.replace('#', '')
  return KINDS.includes(hash) ? hash : 'all'
}

function setKind(kind) {
  state.kind = kind
  state.shown = PAGE_SIZE
  if (state.smart) closeAnswer(false)
  render()
}

segmentsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-kind]')
  if (!btn) return
  const kind = btn.dataset.kind
  history.replaceState(null, '', kind === 'all' ? location.pathname : `#${kind}`)
  setKind(kind)
})
window.addEventListener('hashchange', () => setKind(kindFromHash()))

moreBtn.addEventListener('click', () => {
  state.shown += PAGE_SIZE
  render()
})

clearBtn.addEventListener('click', async () => {
  if (state.kind === 'downloads') {
    if (!confirm('Delete all download records? Downloaded files stay on your computer.')) return
    await window.downloads?.clearHistory?.()
    state.downloads = []
  } else {
    if (!confirm('Clear all browsing and search history?')) return
    await window.lightSailHistory?.clear()
    state.history = []
  }
  render()
})

// ── Instant filter + AI smart search ──────────────────────

let searchSeq = 0

function closeAnswer(rerender = true) {
  searchSeq++
  state.smart = null
  if (rerender) render()
}

smartInput.addEventListener('input', () => {
  const value = smartInput.value.trim()
  smartClear.hidden = !value
  if (state.smart && !state.smart.loading) state.smart = null
  state.filter = value.toLowerCase()
  state.shown = PAGE_SIZE
  render()
})

smartClear.addEventListener('click', () => {
  smartInput.value = ''
  smartClear.hidden = true
  state.filter = ''
  closeAnswer()
  smartInput.focus()
})

document.getElementById('answer-close').addEventListener('click', () => {
  smartInput.value = ''
  smartClear.hidden = true
  state.filter = ''
  closeAnswer()
})

async function runSmartSearch(question) {
  const seq = ++searchSeq
  state.smart = { question, loading: true }
  state.shown = PAGE_SIZE
  smartSubmit.disabled = true
  render()
  try {
    const res = await window.lightSailHistory.smartSearch(question)
    if (seq !== searchSeq) return
    if (!res || res.ok === false) {
      state.smart = { question, answer: res?.error || 'Smart search failed.', results: [], error: '' }
    } else {
      state.smart = { question, ...res }
    }
  } catch (err) {
    if (seq !== searchSeq) return
    state.smart = { question, answer: 'Smart search failed.', results: [], error: err.message }
  } finally {
    if (seq === searchSeq) {
      smartSubmit.disabled = false
      render()
    }
  }
}

smartForm.addEventListener('submit', (e) => {
  e.preventDefault()
  const question = smartInput.value.trim()
  if (!question || !window.lightSailHistory) { smartInput.focus(); return }
  state.filter = ''
  runSmartSearch(question)
})

smartExamples.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-example]')
  if (!chip) return
  smartInput.value = chip.dataset.example
  smartClear.hidden = false
  state.filter = ''
  runSmartSearch(chip.dataset.example)
})

smartVoice?.addEventListener('click', () => {
  const voice = window.voiceInputManager
  if (!voice) return
  if (voice.isListening()) voice.stop()
  else voice.start(smartInput)
})

// ── Live updates ──────────────────────────────────────────

let reloadTimer = null
window.lightSailHistory?.onChanged(() => {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(async () => {
    await loadHistory()
    if (!state.smart) render()
  }, 300)
})

if (window.electronAPI?.on) {
  window.electronAPI.on('download:started', (d) => {
    state.active.push(d)
    render()
  })
  window.electronAPI.on('download:progress', (p) => {
    const d = state.active.find(x => x.id === p.id)
    if (!d) return
    Object.assign(d, { receivedBytes: p.receivedBytes, totalBytes: p.totalBytes, state: p.state })
    renderActiveDownloads()
  })
  window.electronAPI.on('download:finished', async (f) => {
    state.active = state.active.filter(x => x.id !== f.id)
    await loadDownloads()
    render()
  })
}

async function init() {
  state.kind = kindFromHash()
  await Promise.all([loadHistory(), loadDownloads()])
  render()
  if (state.kind !== 'downloads') smartInput.focus()
}

init()
