/**
 * Smart History search — answers natural-language questions about browsing,
 * search and download history ("what did I download on Dec 23?",
 * "when did I search about ferrari and what?").
 *
 * 1. Planner: the LLM turns the question into a structured filter (record types,
 *    keywords + synonyms, local date/time range). Only the question is sent.
 * 2. Filter: runs locally over the stored records.
 * 3. Answer: the LLM writes a short reply from at most ANSWER_RECORDS matches.
 *
 * Without a usable Gemini/OpenAI key it falls back to a local rule-based parser.
 */

const { generateLLMResponse } = require('../../core/llmGateway')

const ANSWER_RECORDS = 40
const MAX_RESULTS = 200
const KINDS = ['visit', 'search', 'download']

const STOPWORDS = new Set(('a an and any are at about did do does for from have how i in is it me my of on or ' +
  'show tell that the this to was were what when where which who why with you your all ' +
  'find list give get look looked visited visit visits open opened went go site sites page pages website websites ' +
  'searched search searches searching download downloaded downloads file files history ' +
  'last past ago today yesterday week weeks month months year years day days').split(' '))

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// ── Records ─────────────────────────────────────────────────

function toRecords(historyEntries = [], downloads = []) {
  const records = []
  for (const e of historyEntries) {
    records.push({
      kind: e.type === 'search' ? 'search' : 'visit',
      id: e.id,
      title: e.title || '',
      url: e.url,
      host: e.host || '',
      timestamp: e.timestamp,
      ...(e.query ? { query: e.query, engine: e.engine } : {})
    })
  }
  for (const d of downloads) {
    if (!d) continue
    records.push({
      kind: 'download',
      id: String(d.id),
      title: d.file || '',
      file: d.file || '',
      url: d.url || '',
      size: d.size || '',
      savePath: d.savePath || '',
      timestamp: d.timestamp || 0
    })
  }
  return records.sort((a, b) => b.timestamp - a.timestamp)
}

function haystack(r) {
  return `${r.title} ${r.query || ''} ${r.file || ''} ${r.url} ${r.engine || ''}`.toLowerCase()
}

function matchesKeyword(text, keyword) {
  const k = keyword.toLowerCase().trim()
  if (!k) return true
  if (text.includes(k)) return true
  const words = k.split(/\s+/).filter(Boolean)
  return words.length > 1 && words.every(w => text.includes(w))
}

function applyFilter(records, filter) {
  const kinds = new Set((filter.kinds || []).filter(k => KINDS.includes(k)))
  const keywords = (filter.keywords || []).map(k => String(k).toLowerCase().trim()).filter(Boolean)
  const from = Number.isFinite(filter.fromMs) ? filter.fromMs : null
  const to = Number.isFinite(filter.toMs) ? filter.toMs : null

  let out = records.filter(r => {
    if (kinds.size && !kinds.has(r.kind)) return false
    if (from !== null && r.timestamp < from) return false
    if (to !== null && r.timestamp > to) return false
    if (keywords.length) {
      const text = haystack(r)
      if (!keywords.some(k => matchesKeyword(text, k))) return false
    }
    return true
  })
  if (filter.sort === 'oldest') out = out.slice().reverse()
  return out.slice(0, MAX_RESULTS)
}

// ── Dates (local time) ─────────────────────────────────────

/** "2025-12-23" or "2025-12-23T14:30" → local epoch ms. endOfRange widens a date-only value to 23:59:59.999. */
function parseLocal(value, endOfRange) {
  if (!value || typeof value !== 'string') return null
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/)
  if (!m) return null
  const [, y, mo, d, h, mi] = m
  if (h === undefined) {
    return endOfRange
      ? new Date(+y, +mo - 1, +d, 23, 59, 59, 999).getTime()
      : new Date(+y, +mo - 1, +d, 0, 0, 0, 0).getTime()
  }
  return new Date(+y, +mo - 1, +d, +h, +mi, endOfRange ? 59 : 0, endOfRange ? 999 : 0).getTime()
}

function localDateString(date) {
  const p = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}

function describeRecord(r) {
  const when = new Date(r.timestamp)
  const stamp = `${localDateString(when)} ${when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
  if (r.kind === 'download') return `[download] ${stamp} — file "${r.file}"${r.size ? ` (${r.size})` : ''} from ${r.url}`
  if (r.kind === 'search') return `[search] ${stamp} — searched ${r.engine || ''} for "${r.query}"`
  return `[visit] ${stamp} — "${r.title || r.host}" ${r.url}`
}

// ── JSON parsing (models sometimes wrap JSON in fences or prose) ──

function extractJson(text) {
  if (!text) return null
  const cleaned = String(text).replace(/```(?:json)?/gi, '').trim()
  try { return JSON.parse(cleaned) } catch (_) {}
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)) } catch (_) {}
  }
  return null
}

// ── Local fallback parser ──────────────────────────────────

function localPlan(question, now = new Date()) {
  const q = question.toLowerCase()
  const kinds = []
  if (/\bdownload/.test(q)) kinds.push('download')
  if (/\bsearch|\blook(ed)? up|\bgoogled?\b/.test(q)) kinds.push('search')
  if (/\bvisit|\bopen(ed)?\b|\bwent\b|\bsite|\bpage|\bwebsite/.test(q)) kinds.push('visit')

  let fromMs = null
  let toMs = null
  const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const endOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime()

  if (/\btoday\b/.test(q)) { fromMs = startOfDay(now); toMs = endOfDay(now) }
  else if (/\byesterday\b/.test(q)) {
    const y = new Date(now); y.setDate(y.getDate() - 1)
    fromMs = startOfDay(y); toMs = endOfDay(y)
  } else if (/\b(last|past) week\b|\bthis week\b/.test(q)) { fromMs = now.getTime() - 7 * 864e5 }
  else if (/\b(last|past) month\b|\bthis month\b/.test(q)) { fromMs = now.getTime() - 31 * 864e5 }
  else {
    // "dec 23", "december 23rd", "23 dec", optional year — default to the most recent past occurrence
    const monthRe = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*'
    const m1 = q.match(new RegExp(`\\b${monthRe}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`))
    const m2 = q.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthRe}(?:,?\\s+(\\d{4}))?`))
    let month = null; let day = null; let year = null
    if (m1) { month = MONTHS.indexOf(m1[1]); day = +m1[2]; year = m1[3] ? +m1[3] : null }
    else if (m2) { month = MONTHS.indexOf(m2[2]); day = +m2[1]; year = m2[3] ? +m2[3] : null }
    if (month !== null && month >= 0 && day >= 1 && day <= 31) {
      if (year === null) {
        year = now.getFullYear()
        if (new Date(year, month, day) > now) year -= 1
      }
      const d = new Date(year, month, day)
      fromMs = startOfDay(d); toMs = endOfDay(d)
    }
  }

  const keywords = q
    .replace(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/g, ' ')
    .replace(/[^a-z0-9.+#\- ]/g, ' ')
    .split(/\s+/)
    .filter(w => w && !STOPWORDS.has(w) && !/^\d{1,4}(st|nd|rd|th)?$/.test(w))

  return { kinds, keywords, fromMs, toMs, sort: 'newest' }
}

function localAnswer(results, plan) {
  if (!results.length) return 'No matching history found.'
  const counts = KINDS.map(k => [k, results.filter(r => r.kind === k).length]).filter(([, n]) => n)
  const label = { visit: 'page visit', search: 'search', download: 'download' }
  const parts = counts.map(([k, n]) => `${n} ${label[k]}${n === 1 ? '' : 's'}`)
  const newest = results[0]
  return `Found ${parts.join(', ')}. Most recent: ${describeRecord(newest).replace(/^\[\w+\] /, '')}.`
}

// ── Service ────────────────────────────────────────────────

class HistorySearchService {
  constructor(aiSettingsService) {
    this.aiSettingsService = aiSettingsService
  }

  /** Prefer the user's main provider; otherwise any saved Gemini/OpenAI key. */
  async _getSettings() {
    try {
      const exec = await this.aiSettingsService.getExecutionSettings()
      if ((exec.provider === 'gemini' || exec.provider === 'openai') && exec.apiKey) {
        return { provider: exec.provider, model: exec.model, apiKey: exec.apiKey }
      }
      const secrets = this.aiSettingsService.secretsStore
      const geminiKey = (await secrets.getApiKey('gemini')) || (await secrets.getVoiceApiKey('gemini'))
      if (geminiKey) return { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: geminiKey }
      const openaiKey = (await secrets.getApiKey('openai')) || (await secrets.getVoiceApiKey('openai'))
      if (openaiKey) return { provider: 'openai', model: 'gpt-4.1-mini', apiKey: openaiKey }
    } catch (err) {
      console.warn('[historySearch] Could not read AI settings:', err.message)
    }
    return null
  }

  async _plan(question, settings, now) {
    const systemPrompt = [
      'You convert a question about the user\'s own browser history into a JSON filter. Reply with JSON only, no prose.',
      'Schema: {"kinds": string[], "keywords": string[], "from": string|null, "to": string|null, "sort": "newest"|"oldest"}',
      '- kinds: subset of ["visit","search","download"]. "visit" = pages opened, "search" = search-engine queries, "download" = downloaded files. Use [] when the question does not limit the type.',
      '- keywords: lower-case topic terms to match against page titles, URLs, search queries and file names. Include the topic plus useful variants/synonyms/related brand or domain names (e.g. "ferrari" → ["ferrari","f1","maranello"]; "pdf files" → [".pdf","pdf"]; "videos" → ["youtube","video"]). Never include dates, filler words, or the words search/download/visit. Use [] when no topic is given.',
      '- from/to: inclusive local date-time range as "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm", or null for unbounded. Resolve relative dates from the current date given below. A date without a year means its most recent occurrence that is not in the future. "morning" = 05:00–12:00, "afternoon" = 12:00–17:00, "evening" = 17:00–21:00, "night" = 21:00–23:59.',
      '- sort: "oldest" only when the user asks for the first/earliest time; otherwise "newest".'
    ].join('\n')
    const userPrompt = `Current local date-time: ${localDateString(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')} (${now.toLocaleDateString('en-US', { weekday: 'long' })})\nQuestion: ${question}`

    const text = await generateLLMResponse({ settings, systemPrompt, userPrompt })
    const json = extractJson(text)
    if (!json || typeof json !== 'object') throw new Error('Planner returned no JSON')
    return {
      kinds: Array.isArray(json.kinds) ? json.kinds.filter(k => KINDS.includes(k)) : [],
      keywords: Array.isArray(json.keywords) ? json.keywords.map(String).filter(Boolean).slice(0, 20) : [],
      fromMs: parseLocal(json.from, false),
      toMs: parseLocal(json.to, true),
      sort: json.sort === 'oldest' ? 'oldest' : 'newest'
    }
  }

  async _answer(question, results, settings, now) {
    const systemPrompt = [
      'You answer questions about the user\'s own browsing, search and download history using only the records provided.',
      'Be concise: 1–4 short sentences or a short bullet list. Mention dates and times in a friendly format (e.g. "Dec 23 at 4:15 PM").',
      'Quote search queries and file names exactly. If the records do not answer the question, say so plainly. Do not invent records.'
    ].join(' ')
    const lines = results.slice(0, ANSWER_RECORDS).map(describeRecord).join('\n')
    const more = results.length > ANSWER_RECORDS ? `\n(${results.length - ANSWER_RECORDS} more matching records not shown)` : ''
    const userPrompt = `Today is ${localDateString(now)}.\nQuestion: ${question}\n\nMatching records (${results.length}):\n${lines}${more}`
    return generateLLMResponse({ settings, systemPrompt, userPrompt })
  }

  async search(question, { history = [], downloads = [] } = {}) {
    const q = String(question || '').trim().slice(0, 500)
    if (!q) return { ok: false, error: 'Type a question about your history.' }

    const now = new Date()
    const records = toRecords(history, downloads)
    const settings = await this._getSettings()

    let plan = null
    let usedAi = false
    let notice = ''
    if (settings) {
      try {
        plan = await this._plan(q, settings, now)
        usedAi = true
      } catch (err) {
        console.warn('[historySearch] Planner failed, using local parser:', err.message)
        notice = /\(429\)/.test(err.message) ? 'AI rate limit reached — showing a basic search instead.' : 'AI search failed — showing a basic search instead.'
      }
    } else {
      notice = 'Add a Gemini or OpenAI key in Controls → AI Settings for smarter answers.'
    }
    if (!plan) plan = localPlan(q, now)

    let results = applyFilter(records, plan)
    // The planner may over-constrain by type; retry without it before giving up
    if (!results.length && plan.kinds.length && plan.keywords.length) {
      results = applyFilter(records, { ...plan, kinds: [] })
    }

    let answer = ''
    if (usedAi && results.length) {
      try {
        answer = (await this._answer(q, results, settings, now)).trim()
      } catch (err) {
        console.warn('[historySearch] Answer step failed:', err.message)
      }
    }
    if (!answer) answer = results.length ? localAnswer(results, plan) : 'Nothing in your history matches that.'

    return {
      ok: true,
      answer,
      results,
      usedAi,
      notice,
      filter: {
        kinds: plan.kinds,
        keywords: plan.keywords,
        from: plan.fromMs,
        to: plan.toMs
      }
    }
  }
}

module.exports = { HistorySearchService, localPlan, applyFilter, toRecords }
