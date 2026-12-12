/**
 * Page-side checks shared by the snapshot builder, the human-check gate (captchaGate.js) and the
 * action executor. Every function here runs inside the page: each must be self-contained, because
 * its source is injected into page scripts through PAGE_HELPERS.
 */

/**
 * 'password' or 'code' when the input takes a secret only the user should type (a password, a
 * one-time or verification code); otherwise null.
 */
function secretKindOf(el) {
  if (!el || el.tagName !== 'INPUT' || el.disabled || el.readOnly) return null
  const type = (el.getAttribute('type') || 'text').toLowerCase()
  const auto = (el.getAttribute('autocomplete') || '').toLowerCase()
  if (type === 'password') return 'password'
  if (auto.includes('one-time-code')) return 'code'
  if (!['text', 'number', 'tel'].includes(type)) return null
  const hint = [el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), auto].join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
  if (/captcha/i.test(hint)) return null
  return /\b(otp|one ?time|verification code|security code|2fa|mfa|two ?factor|totp|auth(entication)? code|passcode|sms code)\b/i.test(hint)
    ? 'code' : null
}

/**
 * The popup drawn over most of el's visible box, or null: the outermost element above it that does
 * not contain el, when that layer is modal (aria-modal, <dialog> shown as modal) or fixed / absolutely
 * positioned over about half the viewport (a modal backdrop or a large box). Fixed headers, floating
 * labels, chat bubbles and docked windows such as a mail compose box are not popups.
 */
function coverOf(el) {
  const r = el.getBoundingClientRect()
  const ours = node => node.hasAttribute('data-lightsail-captcha') || node.hasAttribute('data-autonav-marker')
  let tested = 0
  let blocked = 0
  let hit = null
  for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5]]) {
    const x = r.left + r.width * fx
    const y = r.top + r.height * fy
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
    const top = document.elementsFromPoint(x, y).find(node => !ours(node))
    if (!top) continue
    tested++
    if (top === el || el.contains(top) || top.contains(el)) continue
    blocked++
    hit = hit || top
  }
  if (!hit || blocked * 2 <= tested) return null
  const viewport = innerWidth * innerHeight
  const visibleArea = node => {
    const b = node.getBoundingClientRect()
    return Math.max(0, Math.min(b.right, innerWidth) - Math.max(b.left, 0)) * Math.max(0, Math.min(b.bottom, innerHeight) - Math.max(b.top, 0))
  }
  let root = null
  let popup = false
  for (let node = hit; node && node !== document.body && node !== document.documentElement && !node.contains(el); node = node.parentElement) {
    root = node
    const position = getComputedStyle(node).position
    if (node.getAttribute('aria-modal') === 'true' || (node.tagName === 'DIALOG' && node.matches(':modal'))) popup = true
    else if ((position === 'fixed' || position === 'absolute') && visibleArea(node) >= viewport * 0.45) popup = true
  }
  return popup ? root : null
}

/** A popup's readable box: the popup itself, or for a bare backdrop the dialog shown with it. */
function popupBoxOf(root) {
  if ((root.innerText || '').trim()) return root
  for (const el of document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open], [class*="modal" i], [class*="popup" i]')) {
    const b = el.getBoundingClientRect()
    if (b.width > 40 && b.height > 40 && (el.innerText || '').trim()) return el
  }
  return root
}

/** The control that closes a popup (×, Close, Dismiss, No thanks…), or null. */
function closeControlOf(popup) {
  const LABEL = /^(close|dismiss|×|✕|✖|╳|x|no,? thanks|not now|maybe later|skip|got it)$/i
  const CONTROL = 'button, a, [role="button"]'
  for (const el of popup.querySelectorAll(CONTROL + ', [aria-label], [title], [data-dismiss], [data-bs-dismiss], [class*="close" i]')) {
    const b = el.getBoundingClientRect()
    if (b.width < 8 || b.height < 8) continue
    const named = el.getAttribute('aria-label') || el.getAttribute('title') || ''
    const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')
    if (LABEL.test((named || el.innerText || '').trim()) || /\b(close|dismiss)\b/i.test(named) ||
        el.matches('[data-dismiss], [data-bs-dismiss]') || /(^|[\s_-])close($|[\s_-])|close-?(btn|button|icon)/i.test(cls)) {
      const control = el.closest(CONTROL)
      return control && popup.contains(control) ? control : el
    }
  }
  return null
}

/** Source of the helpers above, for page scripts that call them. */
const PAGE_HELPERS = [secretKindOf, coverOf, popupBoxOf, closeControlOf].map(String).join('\n')

module.exports = { PAGE_HELPERS }
