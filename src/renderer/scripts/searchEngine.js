// Default search engine — shared by the shell (address bar), Home and Controls.
// Saved in localStorage['lightSail-search-engine']; internal pages share the file:// origin,
// so a change in Controls applies everywhere immediately.
;(function () {
  const STORAGE_KEY = 'lightSail-search-engine'
  const DEFAULT_ENGINE = 'google'

  const ENGINES = {
    google: { id: 'google', label: 'Google', url: 'https://www.google.com/search?q=' },
    bing: { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=' },
    duckduckgo: { id: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
    yahoo: { id: 'yahoo', label: 'Yahoo', url: 'https://search.yahoo.com/search?p=' }
  }

  function get() {
    let id = null
    try { id = localStorage.getItem(STORAGE_KEY) } catch (_) {}
    return ENGINES[id] ? id : DEFAULT_ENGINE
  }

  function set(id) {
    if (!ENGINES[id]) return false
    try { localStorage.setItem(STORAGE_KEY, id) } catch (_) { return false }
    return true
  }

  function buildUrl(query) {
    return ENGINES[get()].url + encodeURIComponent(String(query || '').trim())
  }

  /** Address-bar input → URL: full URLs and domains pass through, anything else is searched. */
  function resolve(input) {
    const text = String(input || '').trim()
    if (!text) return ''
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text
    if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(text)) return 'http://' + text
    if (!/\s/.test(text) && /^[^\s.]+(\.[^\s.]+)+(\/.*)?$/.test(text)) return 'https://' + text
    return buildUrl(text)
  }

  window.lightSailSearch = {
    STORAGE_KEY,
    engines: Object.values(ENGINES),
    get,
    set,
    getEngine: () => ENGINES[get()],
    buildUrl,
    resolve
  }
})()
