/*
 * LightSail theme + asset helpers. Load as a classic <script> in <head> (before CSS paints)
 * on every page: shell, Home, Controls, Profile, Tasks.
 *
 *   localStorage['lightSail-theme'] = 'system' | 'light' | 'dark'
 *
 * Internal pages share the file:// origin, so a change in Controls fires a `storage` event in every
 * other open page (shell included) and they all re-theme live.
 */
;(function () {
  const STORAGE_KEY = 'lightSail-theme'
  const root = document.documentElement
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null
  const scriptSrc = document.currentScript && document.currentScript.src
  // scripts/theme.js lives at src/renderer/scripts → repo assets are three levels up
  const ASSET_BASE = scriptSrc ? new URL('../../../assets/', scriptSrc).href : '../../../assets/'
  const listeners = new Set()

  function readPreference() {
    try {
      const value = localStorage.getItem(STORAGE_KEY)
      return value === 'light' || value === 'dark' ? value : 'system'
    } catch (_) {
      return 'system'
    }
  }

  function resolve(pref) {
    if (pref === 'light' || pref === 'dark') return pref
    return media && media.matches ? 'light' : 'dark'
  }

  function apply() {
    const pref = readPreference()
    const theme = resolve(pref)
    root.dataset.theme = theme
    root.dataset.themePref = pref
    listeners.forEach(fn => { try { fn(theme, pref) } catch (_) {} })
    return theme
  }

  function setPreference(pref) {
    try {
      if (pref === 'light' || pref === 'dark') localStorage.setItem(STORAGE_KEY, pref)
      else localStorage.removeItem(STORAGE_KEY)
    } catch (_) {}
    apply()
  }

  /** Try each candidate src in turn; call onExhausted when none load. */
  function loadFirst(img, sources, onExhausted) {
    const queue = sources.filter(Boolean)
    const next = () => {
      const src = queue.shift()
      if (!src) { onExhausted && onExhausted(); return }
      img.onerror = next
      img.src = src
    }
    next()
  }

  /** Brand logo: assets/images/brand/logo.png (user-supplied) → existing circular logo. */
  function mountLogo(img) {
    if (!img) return
    img.onload = () => { img.onload = null }
    loadFirst(img, [
      ASSET_BASE + 'images/brand/logo.png',
      ASSET_BASE + 'images/brand/logo.svg'
    ], () => {
      img.classList.add('is-fallback')
      img.onerror = null
      img.src = ASSET_BASE + 'images/light_sail_logo.jpeg'
    })
  }

  function monogramTone(text) {
    let h = 0
    for (const ch of String(text || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    return String(h % 4)
  }

  /**
   * Fills `container` with a site icon: assets/icons/brands/<id>.svg|png (user-supplied) →
   * the site's own /favicon.ico → pastel monogram.
   */
  function mountSiteIcon(container, { id, url, label, size = 28 }) {
    if (!container) return
    container.innerHTML = ''
    const img = document.createElement('img')
    img.alt = ''
    img.width = size
    img.height = size
    img.className = 'site-icon'
    img.draggable = false
    let origin = ''
    try { origin = new URL(url).origin } catch (_) {}
    const sources = []
    if (id) sources.push(ASSET_BASE + `icons/brands/${id}.svg`, ASSET_BASE + `icons/brands/${id}.png`)
    if (origin) sources.push(origin + '/favicon.ico')
    container.appendChild(img)
    loadFirst(img, sources, () => {
      img.remove()
      const mono = document.createElement('span')
      mono.className = 'monogram'
      mono.dataset.tone = monogramTone(label || id || url)
      mono.style.width = mono.style.height = size + 'px'
      mono.style.fontSize = Math.round(size * 0.42) + 'px'
      mono.textContent = (label || id || '?').trim().charAt(0)
      container.appendChild(mono)
    })
  }

  apply()
  media && media.addEventListener && media.addEventListener('change', apply)
  window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY || e.key === null) apply() })

  window.lightSailTheme = {
    get: () => root.dataset.theme,
    getPreference: readPreference,
    set: setPreference,
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    assetBase: ASSET_BASE,
    mountLogo,
    mountSiteIcon
  }
})()
