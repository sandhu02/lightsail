/**
 * Human-check gate for Auto Navigate and saved-task (Teach Mode) runs.
 *
 * Finds the steps only the user may do in the task tab: human-verification widgets (reCAPTCHA,
 * hCaptcha, Cloudflare Turnstile and interstitials, Arkose, plain text CAPTCHAs) and secret fields
 * (passwords, one-time codes). It shows an in-page prompt asking the user to do them and waits until
 * the widget holds a token / the secret field is submitted, the page moves on, or the user presses
 * Continue / Stop task. The agent never solves a CAPTCHA and never sees what the user types.
 * A widget or field hidden under a popup is reported as covered, so the agent can close the popup
 * before the user is asked.
 *
 * Everything runs in a dedicated isolated world: page scripts cannot read or change the prompt
 * state, and the prompt's DOM lives in a closed shadow root styled through CSSOM (not subject to
 * the page's CSP or Trusted Types). The state lives on the document, so a new page starts clean.
 */

const { setTimeout: delay } = require('node:timers/promises')
const { PAGE_HELPERS } = require('./pageChecks')

const CAPTCHA_WORLD_ID = 1213
const POLL_MS = 500
const GRACE_MS = 1500 // widgets such as Turnstile often pass on their own first
const MAX_WAIT_MS = 10 * 60 * 1000
const INSPECT_TIMEOUT_MS = 4000

/**
 * Runs inside the page (isolated world). References nothing outside itself except the
 * pageChecks.js helpers, which inspect() defines next to it.
 * @param {{ prompt: null | { task: string, reason: string, secret: false|'password'|'code' } }} cmd
 *        prompt: show/update the prompt (secret: also ask for the password / code); null: remove it
 */
function captchaPage(cmd) {
  const state = window.__lightSailCaptcha || (window.__lightSailCaptcha = {
    doc: Math.random().toString(36).slice(2), choice: null, dismissed: false,
    host: null, shadow: null, target: null, scrolledTo: null, focused: null, raf: 0
  })
  const LABELS = {
    recaptcha: 'reCAPTCHA', hcaptcha: 'hCaptcha', turnstile: 'Cloudflare Turnstile check',
    cloudflare: 'Cloudflare "verify you are human" check', arkose: 'verification puzzle', text: 'text CAPTCHA'
  }

  const shown = el => {
    if (!el || !el.isConnected || (state.host && state.host.contains(el))) return false
    const r = el.getBoundingClientRect()
    if (r.width < 20 || r.height < 16) return false
    return !el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true })
  }
  // The token field a widget fills once solved: the nearest one in an enclosing container.
  const tokenNear = (el, selector) => {
    for (let node = el.parentElement, i = 0; node && i < 6; node = node.parentElement, i++) {
      const field = node.querySelector(selector)
      if (field) return field
    }
    return document.querySelector(selector)
  }
  const filled = field => Boolean(field && String(field.value || '').trim())

  const found = []
  const add = (kind, el, solved) => found.push({ kind, el, solved })
  const turnstileFields = new Set()

  for (const frame of document.querySelectorAll('iframe')) {
    const src = frame.src || frame.getAttribute('src') || ''
    if (!src || !shown(frame)) continue
    if (/\/recaptcha\/(api2|enterprise)\/anchor/.test(src)) {
      if (/[?&]size=invisible/.test(src) || frame.closest('.grecaptcha-badge')) continue
      add('recaptcha', frame, filled(tokenNear(frame, 'textarea[name="g-recaptcha-response"]')))
    } else if (/\/recaptcha\/(api2|enterprise)\/bframe/.test(src)) {
      add('recaptcha', frame, false) // the image challenge is open
    } else if (/hcaptcha\.com/.test(src) && /frame=challenge/.test(src)) {
      add('hcaptcha', frame, false)
    } else if (/hcaptcha\.com/.test(src) && /frame=checkbox/.test(src)) {
      add('hcaptcha', frame, filled(tokenNear(frame, 'textarea[name="h-captcha-response"], textarea[name="g-recaptcha-response"]')))
    } else if (/challenges\.cloudflare\.com/.test(src)) {
      const field = tokenNear(frame, 'input[name="cf-turnstile-response"]')
      if (field) turnstileFields.add(field)
      add('turnstile', frame, filled(field))
    } else if (/arkoselabs\.com|funcaptcha\.com/.test(src)) {
      add('arkose', frame, false)
    }
  }
  // Turnstile usually renders its iframe inside a closed shadow root: use the token field's box.
  for (const field of document.querySelectorAll('input[name="cf-turnstile-response"]')) {
    if (turnstileFields.has(field)) continue
    const box = field.closest('.cf-turnstile') || field.parentElement
    if (shown(box)) add('turnstile', box, filled(field))
  }
  // Cloudflare's full-page "Just a moment..." check passes by navigating to the real page.
  if (/^(just a moment|attention required|verifying you are human)/i.test(document.title.trim()) ||
      document.querySelector('#challenge-form, #challenge-stage, #challenge-running, #cf-challenge-running, #challenge-body-text')) {
    add('cloudflare', found.find(f => f.kind === 'turnstile')?.el || null, false)
  }
  // Plain text CAPTCHAs: a visible field named for it. Only the user can tell when it is right.
  for (const input of document.querySelectorAll('input:not([type]), input[type="text"], input[type="number"], input[type="tel"]')) {
    const hint = [input.name, input.id, input.placeholder, input.getAttribute('aria-label')].join(' ')
    if (/captcha/i.test(hint) && !/recaptcha|hcaptcha|turnstile/i.test(hint) && shown(input)) add('text', input, false)
  }

  const pending = found.filter(f => !f.solved)
  const main = pending[0] || found[0] || null
  const captchaCover = pending[0] && pending[0].el ? coverOf(pending[0].el) : null
  const captcha = {
    present: found.length > 0,
    solved: found.length > 0 && pending.length === 0,
    kind: main ? main.kind : null,
    label: main ? LABELS[main.kind] : '',
    covered: Boolean(captchaCover) // hidden under a popup: the user cannot see it yet
  }

  // Fields only the user fills: passwords and one-time codes (their values never leave the page)
  const secrets = []
  for (const input of document.querySelectorAll('input')) {
    const kind = secretKindOf(input)
    if (kind && shown(input)) secrets.push({ kind, el: input, filled: Boolean(input.value), cover: coverOf(input) })
  }
  const emptySecrets = secrets.filter(s => !s.filled)
  const field = emptySecrets[0] || secrets[0] || null
  const filledByLightSail = window.__lightSailFilled // fillSignIn() marks the fields it filled
  const secret = {
    present: secrets.length > 0,
    filled: secrets.length > 0 && emptySecrets.length === 0,
    kind: field ? field.kind : null,
    covered: secrets.length > 0 && secrets.every(s => s.cover),
    saved: Boolean(field && field.filled && filledByLightSail && filledByLightSail.has(field.el))
  }
  const cover = captchaCover || (field && field.cover) || null
  const popup = cover ? { text: (popupBoxOf(cover).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 100) } : null

  if (cmd.prompt) render(cmd.prompt)
  else remove()

  const choice = state.choice
  state.choice = null
  return { doc: state.doc, captcha, secret, popup, choice, dismissed: state.dismissed }

  function remove() {
    cancelAnimationFrame(state.raf)
    state.raf = 0
    if (state.host) state.host.remove()
    state.host = state.shadow = state.target = null
  }

  function render(prompt) {
    if (!state.host || !state.host.isConnected) build()
    const $ = sel => state.shadow.querySelector(sel)
    const item = pending[0] || null
    const kind = item ? item.kind : null
    const ask = prompt.secret ? field : null
    let title = 'Solve the CAPTCHA'
    let message
    if (ask) {
      const code = ask.kind === 'code'
      title = code ? 'Enter the verification code' : 'Sign in to continue'
      message = (code ? 'Type the code you received into the highlighted field' : 'Enter your sign-in details on this page') +
        (item ? ` and complete the ${LABELS[kind]}` : '') +
        (code ? ', then press Continue. The code is not sent to the AI.' : ', then sign in or press Continue. Your password is not sent to the AI.')
    } else if (kind === 'text') {
      message = 'Type the characters shown in the CAPTCHA, then press Continue.'
    } else if (kind) {
      message = `Complete the ${LABELS[kind]} on this page. The task carries on by itself once it is solved.`
    } else {
      message = (prompt.reason ? prompt.reason.replace(/\s+$/, '') + ' ' : 'This page asks you to prove you are human. ') +
        'Complete the check, then press Continue.'
    }
    // Something the user must reach is under a popup: point at the popup's close button first
    const blocking = ask ? ask.cover || captchaCover : captchaCover
    const close = blocking ? closeControlOf(popupBoxOf(blocking)) || closeControlOf(blocking) : null
    if (blocking) message = `A popup is covering it. Close the popup first${close ? ' (highlighted)' : ''}. ` + message
    $('.eyebrow').textContent = prompt.task ? `Task paused · ${prompt.task}` : 'Task paused'
    $('.title').textContent = title
    $('.message').textContent = message
    const askField = ask && !ask.filled ? ask.el : null
    state.target = blocking ? close : askField || (item && item.el) || (ask && ask.el) || null
    if (state.target && state.scrolledTo !== state.target) {
      state.scrolledTo = state.target
      state.target.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
    // Put the caret in the field the user has to fill (once, so their own clicks are not undone)
    if (!blocking && askField && state.focused !== askField) {
      state.focused = askField
      askField.focus({ preventScroll: true })
    }
    if (!state.raf) state.raf = requestAnimationFrame(track)
  }

  // Keeps the highlight ring on the widget and the card on the other half of the viewport.
  function track() {
    if (!state.shadow) { state.raf = 0; return }
    const ring = state.shadow.querySelector('.ring')
    const card = state.shadow.querySelector('.card')
    const el = state.target
    let place = 'top'
    if (el && el.isConnected) {
      const r = el.getBoundingClientRect()
      ring.style.display = 'block'
      ring.style.left = (r.left - 6) + 'px'
      ring.style.top = (r.top - 6) + 'px'
      ring.style.width = (r.width + 12) + 'px'
      ring.style.height = (r.height + 12) + 'px'
      if (r.top + r.height / 2 < window.innerHeight / 2) place = 'bottom'
    } else {
      ring.style.display = 'none'
    }
    if (card.dataset.place !== place) card.dataset.place = place
    state.raf = requestAnimationFrame(track)
  }

  function build() {
    const host = document.createElement('lightsail-captcha-prompt')
    host.setAttribute('data-lightsail-captcha', '')
    for (const [name, value] of [['all', 'initial'], ['position', 'fixed'], ['inset', '0'], ['display', 'block'],
      ['z-index', '2147483647'], ['pointer-events', 'none']]) host.style.setProperty(name, value, 'important')
    const shadow = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`
      :host { all: initial; }
      * { box-sizing: border-box; }
      .ring {
        position: fixed; display: none; border-radius: 12px; pointer-events: none;
        border: 2px solid #F1D9A6; box-shadow: 0 0 0 6px rgba(241, 217, 166, 0.22);
        animation: pulse 1.6s ease-in-out infinite;
      }
      .card {
        position: fixed; right: 16px; top: 16px; width: 340px; max-width: calc(100vw - 32px);
        padding: 16px 16px 14px; border-radius: 18px; pointer-events: auto;
        background: rgba(37, 39, 47, 0.94); border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
        -webkit-backdrop-filter: blur(16px); backdrop-filter: blur(16px);
        color: #F2F3F5; font: 400 14px/1.45 'Aeonik', 'DM Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
        animation: enter 0.22s cubic-bezier(0.4, 0, 0.2, 1);
      }
      .card[data-place="bottom"] { top: auto; bottom: 16px; }
      .eyebrow {
        display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
        padding: 3px 9px; border-radius: 999px; background: rgba(241, 217, 166, 0.14); color: #F1D9A6;
        font-size: 11px; font-weight: 500; letter-spacing: 0.04em;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .title { margin: 10px 0 4px; font-size: 17px; font-weight: 600; line-height: 1.3; }
      .message { margin: 0; color: #A2A6B1; }
      .actions { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
      .waiting { display: inline-flex; align-items: center; gap: 7px; margin-right: auto; color: #A2A6B1; font-size: 12px; }
      .waiting::before {
        content: ''; width: 7px; height: 7px; border-radius: 50%; background: #F1D9A6;
        animation: blink 1.2s ease-in-out infinite;
      }
      button {
        height: 32px; padding: 0 14px; border-radius: 999px; cursor: pointer;
        font-family: inherit; font-size: 13px; font-weight: 500; line-height: 1;
        transition: background 0.15s, opacity 0.15s;
      }
      button:focus-visible { outline: none; box-shadow: 0 0 0 3px rgba(171, 213, 233, 0.35); }
      button:disabled { opacity: 0.55; cursor: default; }
      .stop { background: transparent; color: #F2F3F5; border: 1px solid rgba(255, 255, 255, 0.12); }
      .stop:hover:not(:disabled) { background: rgba(255, 255, 255, 0.06); }
      .continue { background: #ABD5E9; color: #0B0D12; border: 1px solid transparent; }
      .continue:hover:not(:disabled) { background: #BFE0EF; }
      @keyframes pulse { 50% { box-shadow: 0 0 0 10px rgba(241, 217, 166, 0.08); } }
      @keyframes blink { 50% { opacity: 0.35; } }
      @keyframes enter { from { opacity: 0; transform: translateY(-6px); } }
      @media (prefers-reduced-motion: reduce) { .ring, .card, .waiting::before { animation: none; } }
    `)
    shadow.adoptedStyleSheets = [sheet]

    const el = (tag, className, text) => {
      const node = document.createElement(tag)
      if (className) node.className = className
      if (text) node.textContent = text
      return node
    }
    const ring = el('div', 'ring')
    const card = el('section', 'card')
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'false')
    card.setAttribute('aria-labelledby', 'lightsail-captcha-title')
    const title = el('h2', 'title', 'Solve the CAPTCHA')
    title.id = 'lightsail-captcha-title'
    const message = el('p', 'message')
    message.setAttribute('aria-live', 'polite')
    const waiting = el('span', 'waiting', 'Waiting for you…')
    const stop = el('button', 'stop', 'Stop task')
    const go = el('button', 'continue', 'Continue')
    stop.type = go.type = 'button'
    const choose = (choice, text) => {
      state.choice = choice
      if (choice === 'continue') state.dismissed = true
      waiting.textContent = text
      stop.disabled = go.disabled = true
    }
    stop.addEventListener('click', () => choose('stop', 'Stopping…'))
    go.addEventListener('click', () => choose('continue', 'Continuing…'))
    const actions = el('div', 'actions')
    actions.append(waiting, stop, go)
    card.append(el('span', 'eyebrow'), title, message, actions)
    shadow.append(ring, card)
    // On <html>, not <body>: a transformed body would otherwise become the fixed-position container
    document.documentElement.appendChild(host)
    state.host = host
    state.shadow = shadow
  }
}

/**
 * Runs inside the page (same isolated world as captchaPage). Fills the first visible, empty password
 * field that is not under a popup and not a "new password" field with the saved password, and an empty
 * username field next to it with the saved username. Marks the filled field for captchaPage.
 * @param {{ username: string, password: string }} cmd
 */
function signInPage(cmd) {
  const filledSet = window.__lightSailFilled || (window.__lightSailFilled = new WeakSet())
  const visible = el => {
    const r = el.getBoundingClientRect()
    if (r.width < 20 || r.height < 10) return false
    return !el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true })
  }
  const password = [...document.querySelectorAll('input')].find(el => secretKindOf(el) === 'password' && !el.value &&
    !/new-password/i.test(el.getAttribute('autocomplete') || '') && visible(el) && !coverOf(el))
  if (!password) return { filled: false }

  const fill = (el, value) => {
    el.focus({ preventScroll: true })
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  // The username field: a username-like field of the same form (or page), else the last text field
  // before the password in the same form. Never a search box.
  let username = false
  if (cmd.username) {
    const scope = password.form || document
    const candidates = [...scope.querySelectorAll('input')].filter(el => el !== password && !el.disabled && !el.readOnly &&
      ['', 'text', 'email', 'tel'].includes((el.getAttribute('type') || '').toLowerCase()) && !secretKindOf(el) &&
      el.getAttribute('role') !== 'searchbox' && !/^(q|query|search)$/i.test(el.name || '') && visible(el))
    const looksLikeUsername = el => /username|email/i.test(el.getAttribute('autocomplete') || '') || el.type === 'email' ||
      /user|e-?mail|login|log-in|sign.?in|identifier|account|roll|registration|member|customer/i.test(
        [el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' '))
    const before = password.form ? candidates.filter(el => el.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING) : []
    const target = candidates.find(looksLikeUsername) || before[before.length - 1]
    if (target && !target.value.trim()) {
      fill(target, cmd.username)
      username = true
    }
  }
  fill(password, cmd.password)
  filledSet.add(password)
  return { filled: true, username }
}

/**
 * @typedef {Object} HumanCheckState
 * @property {string} doc - Changes when the page is a new document
 * @property {{ present: boolean, solved: boolean, kind: string|null, label: string, covered: boolean }} captcha
 * @property {{ present: boolean, filled: boolean, kind: null|'password'|'code', covered: boolean, saved: boolean }} secret - Visible
 *           password / code fields (saved: LightSail filled the field in from a saved sign-in)
 * @property {null | { text: string }} popup - The popup covering the CAPTCHA or the secret field
 * @property {null|'continue'|'stop'} choice - Button the user pressed on the prompt since the last call
 * @property {boolean} dismissed - The user pressed Continue on this page
 */

/**
 * Runs the page script; resolves null when the page can't be inspected (loading, destroyed).
 * @returns {Promise<HumanCheckState|null>}
 */
function inspect(webContents, prompt = null) {
  return runInPage(webContents, captchaPage, { prompt })
}

/** Runs fn(arg) in the page's CAPTCHA world, next to the pageChecks.js helpers; null on failure. */
async function runInPage(webContents, fn, arg) {
  if (!webContents || webContents.isDestroyed()) return null
  const code = `(() => {\n${PAGE_HELPERS}\nreturn (${fn.toString()})(${JSON.stringify(arg)})\n})()`
  let timer
  try {
    return await Promise.race([
      webContents.executeJavaScriptInIsolatedWorld(CAPTCHA_WORLD_ID, [{ code }]),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), INSPECT_TIMEOUT_MS) })
    ])
  } catch (_) {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** Current CAPTCHA / secret-field state of the page (removes any prompt left on it). */
function detectCaptcha(webContents) {
  return inspect(webContents, null)
}

/**
 * Fills a saved sign-in into the page: the password (and the username, when its field is empty).
 * The caller checks that the page is on the sign-in's own origin.
 * @returns {Promise<null | { filled: boolean, username?: boolean }>}
 */
function fillSignIn(webContents, { username = '', password = '' } = {}) {
  if (!password) return Promise.resolve(null)
  return runInPage(webContents, signInPage, { username, password })
}

/**
 * Shows the prompt and waits for the user.
 *
 * @param {Electron.WebContents} webContents
 * @param {Object} opts
 * @param {AbortSignal} [opts.signal]  - Run cancellation
 * @param {string} [opts.task]         - Task name shown on the prompt
 * @param {string} [opts.reason]       - Why the agent asked (explicit waits)
 * @param {boolean} [opts.explicit]    - true: the agent asked (show at once; a widget that already looks
 *                                       solved does not end the wait). false: an unsolved widget was detected.
 * @param {false|'password'|'code'} [opts.secret] - Also ask the user to type a password / code into the page.
 *        Typing alone never ends the wait (the user may not be done): submitting (the page moves on or the
 *        field goes away) or Continue does.
 * @param {() => void} [opts.onShow]   - Called once, when the prompt first appears
 * @returns {Promise<{ outcome: 'solved'|'continued'|'stop'|'stopped'|'timeout'|'closed', kind: string|null, label: string }>}
 */
async function waitForCaptcha(webContents, { signal, task = '', reason = '', explicit = false, secret = false, onShow } = {}) {
  const started = Date.now()
  const graceMs = explicit || secret ? 0 : GRACE_MS
  let firstDoc = null
  let seenUnsolved = !explicit
  let clearPolls = 0
  let showing = false
  let kind = null
  let label = ''
  const finish = outcome => ({ outcome, kind, label })
  try {
    while (true) {
      if (signal?.aborted) return finish('stopped')
      if (!webContents || webContents.isDestroyed()) return finish('closed')
      if (Date.now() - started > MAX_WAIT_MS) return finish('timeout')
      if (!showing && Date.now() - started >= graceMs) {
        showing = true
        try { onShow?.() } catch (_) {}
      }
      const state = await inspect(webContents, showing ? { task, reason, secret } : null)
      if (signal?.aborted) return finish('stopped')
      if (state) {
        firstDoc = firstDoc || state.doc
        const { captcha } = state
        if (captcha.present && !captcha.solved) {
          seenUnsolved = true
          kind = captcha.kind
          label = captcha.label
        }
        if (state.choice === 'stop') return finish('stop')
        if (state.choice === 'continue') return finish('continued')
        const moved = state.doc !== firstDoc
        const captchaClear = captcha.present ? captcha.solved : true
        const secretClear = !secret || !state.secret.present
        const clear = captchaClear && secretClear && (seenUnsolved || moved || Boolean(secret))
        clearPolls = clear ? clearPolls + 1 : 0
        if (clearPolls >= 2) return finish('solved')
      }
      await delay(POLL_MS, undefined, { signal }).catch(() => {})
    }
  } finally {
    await inspect(webContents, null)
  }
}

/** Whether a failed run's summary blames a CAPTCHA / human check. */
function mentionsCaptcha(text) {
  return /captcha|not a robot|verify (that )?you(['’]| a)re (a )?human|human verification|robot check/i.test(String(text || ''))
}

/** Whether a failed run's summary blames a missing password, sign-in or verification code. */
function mentionsSignIn(text) {
  return /password|passcode|credential|sign[- ]?in|log[- ]?in|verification code|one[- ]time|\botp\b|2fa|two[- ]factor/i.test(String(text || ''))
}

module.exports = { detectCaptcha, waitForCaptcha, fillSignIn, mentionsCaptcha, mentionsSignIn, CAPTCHA_WORLD_ID }
