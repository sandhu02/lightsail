/**
 * Turns the raw recorder event stream into a compact list of user actions.
 *
 * Raw event: { type, t, url, el?, value?, key?, dy? }
 *   type ∈ click | input | select | key | submit | copy | paste | scroll | navigate
 *
 * Normalised action: { id: 'E1', type, t, url, el?, value?, pressEnter?, key?, sensitive? }
 *   type ∈ click | type | select | key | submit | copy | paste | scroll | navigate
 */

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number', 'password'])

function isTextEntry(el) {
  if (!el) return false
  if (el.tag === 'textarea' || el.contentEditable) return true
  return el.tag === 'input' && TEXT_INPUT_TYPES.has(String(el.type || '').toLowerCase())
}

function elKey(el) {
  if (!el) return ''
  return (el.selectors && el.selectors[0]) || `${el.tag}|${el.name || ''}|${el.placeholder || ''}|${el.text || ''}`
}

function normalizeEvents(rawEvents) {
  const events = [...rawEvents].sort((a, b) => a.t - b.t)
  const out = []
  const last = () => out[out.length - 1]

  for (const ev of events) {
    const prev = last()

    switch (ev.type) {
      case 'input': {
        const value = ev.el?.isSensitive ? '' : String(ev.value ?? '')
        if (prev && prev.type === 'type' && elKey(prev.el) === elKey(ev.el)) {
          prev.value = value
          prev.t = ev.t
        } else {
          out.push({ type: 'type', t: ev.t, url: ev.url, el: ev.el, value, sensitive: Boolean(ev.el?.isSensitive) })
        }
        break
      }
      case 'key': {
        if (ev.key === 'Enter') {
          if (prev && prev.type === 'type' && !prev.pressEnter && ev.t - prev.t < 8000) {
            prev.pressEnter = true
            prev.t = ev.t
          } else {
            out.push({ type: 'key', t: ev.t, url: ev.url, el: ev.el, key: 'Enter' })
          }
        } else if (ev.key === 'Escape') {
          out.push({ type: 'key', t: ev.t, url: ev.url, el: ev.el, key: 'Escape' })
        }
        break
      }
      case 'click': {
        out.push({ type: 'click', t: ev.t, url: ev.url, el: ev.el, focusClick: isTextEntry(ev.el) })
        break
      }
      case 'select': {
        if (prev && prev.type === 'select' && elKey(prev.el) === elKey(ev.el)) {
          prev.value = ev.value
          prev.t = ev.t
        } else {
          out.push({ type: 'select', t: ev.t, url: ev.url, el: ev.el, value: ev.value })
        }
        break
      }
      case 'submit': {
        const causedByPrev = prev && ev.t - prev.t < 2500 &&
          ((prev.type === 'type' && prev.pressEnter) || prev.type === 'click' || prev.type === 'key')
        if (!causedByPrev) out.push({ type: 'submit', t: ev.t, url: ev.url, el: ev.el })
        break
      }
      case 'scroll': {
        if (prev && prev.type === 'scroll') {
          prev.dy = (prev.dy || 0) + (ev.dy || 0)
          prev.t = ev.t
        } else {
          out.push({ type: 'scroll', t: ev.t, url: ev.url, dy: ev.dy || 0 })
        }
        break
      }
      case 'navigate': {
        const url = String(ev.url || '')
        if (!/^https?:/i.test(url)) break
        // Navigation caused by the previous action is implied by that action
        const recent = Boolean(prev) && ev.t - prev.t < 3500
        const caused = recent && (
          ['click', 'submit', 'key', 'select'].includes(prev.type) ||
          (prev.type === 'type' && prev.pressEnter)
        )
        const duplicate = Boolean(prev) && prev.type === 'navigate' && prev.url === url
        if (!caused && !duplicate) out.push({ type: 'navigate', t: ev.t, url })
        break
      }
      case 'copy':
      case 'paste':
        out.push({ type: ev.type, t: ev.t, url: ev.url, el: ev.el })
        break
      default:
        break
    }
  }

  // Drop focus clicks immediately followed by typing into the same field
  const cleaned = out.filter((a, i) => {
    if (a.type === 'click' && a.focusClick) {
      const next = out[i + 1]
      if (next && next.type === 'type' && elKey(next.el) === elKey(a.el)) return false
    }
    if (a.type === 'type' && !a.value && !a.sensitive && !a.pressEnter) return false
    if (a.type === 'scroll' && Math.abs(a.dy || 0) < 150) return false
    return true
  })

  // Trailing scrolls (reading at the end) carry no intent
  while (cleaned.length && cleaned[cleaned.length - 1].type === 'scroll') cleaned.pop()

  return cleaned.map((a, i) => {
    const { focusClick, ...rest } = a
    return { id: `E${i + 1}`, ...rest }
  })
}

const CONTENT_ROLES = new Set(['row', 'listitem', 'article', 'option', 'gridcell', 'treeitem'])
const CONTENT_TAGS = new Set(['tr', 'li', 'article'])

/** A clicked list row with long text (a mail, a result, a product) is content, not a control. */
function looksLikeContentItem(el) {
  if (!el) return false
  const listLike = CONTENT_ROLES.has(String(el.role || '').toLowerCase()) || CONTENT_TAGS.has(String(el.tag || '').toLowerCase())
  return listLike && String(el.text || '').length >= 30
}

/** Number of meaningful (non-scroll) actions. */
function countActions(actions) {
  return actions.filter(a => a.type !== 'scroll').length
}

const SENSITIVE_VALUE = {
  password: 'value=<PASSWORD, hidden: LightSail saves it and fills it in>',
  code: 'value=<VERIFICATION CODE, hidden: the user types it on each run>',
  card: 'value=<SENSITIVE, hidden>' // also any other masked field
}

/** One compact line per action for the LLM prompt. Never includes sensitive values. */
function actionsToPromptText(actions, startedAt) {
  return actions.map(a => {
    const secs = Math.max(0, Math.round((a.t - startedAt) / 1000))
    const parts = [`${a.id} [${secs}s] ${a.type.toUpperCase()}`]
    if (a.el) {
      const d = []
      if (a.el.role || a.el.tag) d.push(a.el.role || a.el.tag)
      if (a.el.text) d.push(`text="${a.el.text}"`)
      if (a.el.ariaLabel) d.push(`aria-label="${a.el.ariaLabel}"`)
      if (a.el.placeholder) d.push(`placeholder="${a.el.placeholder}"`)
      if (a.el.name) d.push(`name="${a.el.name}"`)
      if (a.el.href) d.push(`href="${String(a.el.href).slice(0, 120)}"`)
      parts.push(`on ${d.join(' ')}`)
    }
    if (a.type === 'type') parts.push(a.sensitive ? SENSITIVE_VALUE[a.el?.sensitiveKind] || SENSITIVE_VALUE.card : `value="${a.value}"`)
    if (a.type === 'click' && looksLikeContentItem(a.el)) parts.push('[list item: likely an example of run-dependent content]')
    if (a.pressEnter) parts.push('then pressed Enter')
    if (a.type === 'select') parts.push(`option="${a.value}"`)
    if (a.type === 'key') parts.push(`key=${a.key}`)
    if (a.type === 'scroll') parts.push(`${a.dy > 0 ? 'down' : 'up'} ${Math.abs(Math.round(a.dy))}px`)
    if (a.type === 'navigate') parts.push(`to ${a.url}`)
    else if (a.url) parts.push(`(page: ${String(a.url).slice(0, 120)})`)
    return parts.join(' ')
  }).join('\n')
}

module.exports = { normalizeEvents, countActions, actionsToPromptText, looksLikeContentItem }
