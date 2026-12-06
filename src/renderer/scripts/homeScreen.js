const googleSearchEl = document.getElementById('google-search')
const searchForm = document.getElementById('search-form')
const ghostBtn = document.getElementById('ghost-mode-btn')
const wallpaperLayer = document.getElementById('wallpaper-layer')
const ghostStatusHint = document.getElementById('ghost-status-hint')
const WALLPAPER_KEY = 'lightSail-wallpaper'
const SHORTCUTS_KEY = 'lightSail-shortcuts'
const MAX_SHORTCUTS = 11 // + the Add tile = 3 rows of 4

window.lightSailTheme?.mountLogo(document.getElementById('home-logo'))

// ── Navigation helper: keeps Ghost Mode semantics when available ──
function openUrl(url) {
    if (window.ghostMode?.navigate) {
        window.ghostMode.navigate(url)
    } else {
        window.location.href = url
    }
}

// ── Wallpaper ──────────────────────────────────────────────────────
function applyWallpaper(wallpaper) {
    if (!wallpaperLayer) return
    const wp = wallpaper || 'none'
    const hasWallpaper = wp !== 'none'
    document.body.classList.toggle('has-wallpaper', hasWallpaper)
    if (!hasWallpaper) {
        wallpaperLayer.style.backgroundImage = ''
    } else if (wp.startsWith('file://') || wp.startsWith('data:')) {
        wallpaperLayer.style.backgroundImage = `url('${wp}')`
    } else {
        wallpaperLayer.style.backgroundImage = `url('../../../assets/images/${wp}')`
    }
}

function updateGhostUI(isGhost) {
    document.body.classList.toggle('ghost-mode-active', isGhost)
    if (ghostBtn) {
        ghostBtn.setAttribute('aria-pressed', String(isGhost))
        ghostBtn.title = isGhost
            ? 'Ghost Mode is ON for this tab (Click to disable)'
            : 'Ghost Mode is OFF for this tab (Click to enable)'
    }
    if (googleSearchEl) {
        googleSearchEl.placeholder = isGhost ? 'Search privately in Ghost Mode' : 'What are you looking for today?'
    }
    if (ghostStatusHint) {
        ghostStatusHint.textContent = isGhost ? 'Ghost Mode active — history and account data are not saved' : ''
    }
}

async function init() {
    let savedWallpaper = null
    try { savedWallpaper = localStorage.getItem(WALLPAPER_KEY) } catch (_) {}
    if (window.ghostMode?.getSavedWallpaper) {
        try {
            const serverWp = await window.ghostMode.getSavedWallpaper()
            if (serverWp) savedWallpaper = serverWp
        } catch (_) {}
    }
    applyWallpaper(savedWallpaper || 'none')
    if (savedWallpaper && window.ghostMode?.syncWallpaper) {
        window.ghostMode.syncWallpaper(savedWallpaper)
    }

    if (window.ghostMode?.getState) {
        try {
            const state = await window.ghostMode.getState()
            updateGhostUI(Boolean(state?.isGhost))
        } catch (e) {
            console.error('Failed to get ghost state:', e)
        }
    }
}

init()

// Wallpaper changed in Controls (another tab) → update live
window.addEventListener('storage', (e) => {
    if (e.key === WALLPAPER_KEY) applyWallpaper(e.newValue || 'none')
    if (e.key === SHORTCUTS_KEY) renderShortcuts()
})

// ── Ghost Mode toggle ──
if (ghostBtn) {
    ghostBtn.addEventListener('click', async () => {
        ghostBtn.disabled = true
        try {
            if (window.ghostMode?.toggle) {
                const res = await window.ghostMode.toggle()
                updateGhostUI(Boolean(res?.isGhost))
            } else {
                updateGhostUI(!document.body.classList.contains('ghost-mode-active'))
            }
        } catch (err) {
            console.error('Failed to toggle ghost mode:', err)
        } finally {
            ghostBtn.disabled = false
        }
    })
}

// ── Search (Enter or the Search button) ──
function looksLikeUrl(text) {
    return /^[a-z]+:\/\//i.test(text) || (!/\s/.test(text) && /^[^\s.]+\.[^\s]{2,}/.test(text))
}

searchForm?.addEventListener('submit', (e) => {
    e.preventDefault()
    const query = googleSearchEl.value.trim()
    if (!query) { googleSearchEl.focus(); return }
    const targetUrl = looksLikeUrl(query)
        ? (/^[a-z]+:\/\//i.test(query) ? query : `https://${query}`)
        : (window.lightSailSearch?.buildUrl(query) ?? `https://www.google.com/search?q=${encodeURIComponent(query)}`)
    openUrl(targetUrl)
    googleSearchEl.value = ''
})

// ── Voice ──
const voiceBtn = document.querySelector('.voice-btn')
if (voiceBtn && googleSearchEl) {
    voiceBtn.addEventListener('click', () => {
        window.voiceInputManager?.start(googleSearchEl)
    })
}

// ── Shortcut tiles ─────────────────────────────────────────────────
const DEFAULT_SHORTCUTS = [
    { id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com' },
    { id: 'github', label: 'GitHub', url: 'https://github.com' },
    { id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com' },
    { id: 'wikipedia', label: 'Wikipedia', url: 'https://www.wikipedia.org' },
    { id: 'reddit', label: 'Reddit', url: 'https://www.reddit.com' },
    { id: 'netflix', label: 'Netflix', url: 'https://www.netflix.com' },
    { id: 'figma', label: 'Figma', url: 'https://www.figma.com' }
]

function loadShortcuts() {
    try {
        const raw = localStorage.getItem(SHORTCUTS_KEY)
        if (!raw) return DEFAULT_SHORTCUTS.slice()
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return DEFAULT_SHORTCUTS.slice()
        return parsed.filter(s => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url)).slice(0, MAX_SHORTCUTS)
    } catch (_) {
        return DEFAULT_SHORTCUTS.slice()
    }
}

function saveShortcuts(list) {
    try { localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(list)) } catch (_) {}
}

function renderShortcuts() {
    const grid = document.getElementById('shortcut-grid')
    if (!grid) return
    const shortcuts = loadShortcuts()
    grid.innerHTML = ''

    shortcuts.forEach((item, index) => {
        const tile = document.createElement('div')
        tile.className = 'tile'
        tile.setAttribute('role', 'listitem')

        const link = document.createElement('a')
        link.className = 'tile-link'
        link.href = item.url
        link.title = item.url
        link.addEventListener('click', (e) => { e.preventDefault(); openUrl(item.url) })

        const icon = document.createElement('span')
        icon.className = 'tile-icon'
        const label = document.createElement('span')
        label.className = 'tile-label'
        label.textContent = item.label
        link.append(icon, label)

        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'tile-remove'
        remove.title = `Remove ${item.label}`
        remove.setAttribute('aria-label', `Remove ${item.label}`)
        remove.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
        remove.addEventListener('click', () => {
            const next = loadShortcuts()
            next.splice(index, 1)
            saveShortcuts(next)
            renderShortcuts()
        })

        tile.append(link, remove)
        grid.appendChild(tile)
        window.lightSailTheme?.mountSiteIcon(icon, { ...item, size: 36 })
    })

    if (shortcuts.length < MAX_SHORTCUTS) {
        const tile = document.createElement('div')
        tile.className = 'tile'
        tile.setAttribute('role', 'listitem')
        tile.innerHTML = `
            <button type="button" class="tile-add">
                <span class="tile-icon"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M7 1.5v11M1.5 7h11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>
                <span class="tile-label">Add</span>
            </button>`
        tile.querySelector('.tile-add').addEventListener('click', openShortcutDialog)
        grid.appendChild(tile)
    }
}

// ── Add-shortcut dialog ──
const shortcutDialog = document.getElementById('shortcut-dialog')
const shortcutForm = document.getElementById('shortcut-form')
const shortcutName = document.getElementById('shortcut-name')
const shortcutUrl = document.getElementById('shortcut-url')
const shortcutError = document.getElementById('shortcut-error')

function openShortcutDialog() {
    if (!shortcutDialog) return
    shortcutForm.reset()
    shortcutError.hidden = true
    shortcutDialog.showModal()
    shortcutName.focus()
}

document.getElementById('shortcut-cancel')?.addEventListener('click', () => shortcutDialog.close())

shortcutForm?.addEventListener('submit', (e) => {
    e.preventDefault()
    const label = shortcutName.value.trim()
    let raw = shortcutUrl.value.trim()
    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`
    let url
    try {
        url = new URL(raw)
        if (!url.hostname.includes('.')) throw new Error('bad host')
    } catch (_) {
        shortcutError.textContent = 'Enter a valid web address, like figma.com'
        shortcutError.hidden = false
        shortcutUrl.focus()
        return
    }
    const list = loadShortcuts()
    list.push({ label: label || url.hostname.replace(/^www\./, ''), url: url.href })
    saveShortcuts(list.slice(0, MAX_SHORTCUTS))
    shortcutDialog.close()
    renderShortcuts()
})

renderShortcuts()

// ── Teach Mode toggle ──────────────────────────────────────────────
const teachBtn = document.getElementById('teach-mode-btn')
const teachHint = document.getElementById('teach-status-hint')
const teachUploadLink = document.getElementById('teach-upload-link')
let teachState = { state: 'idle' }

function renderTeachUI() {
    if (!teachBtn) return
    const isGhost = document.body.classList.contains('ghost-mode-active')
    const recordingHere = teachState.state === 'recording' && teachState.isThisTab
    const busyElsewhere = (teachState.state === 'recording' && !teachState.isThisTab) || teachState.state === 'analyzing'

    document.body.classList.toggle('teach-mode-active', recordingHere)
    teachBtn.setAttribute('aria-pressed', String(recordingHere))
    const teachLabel = document.getElementById('teach-mode-label')
    if (teachLabel) teachLabel.textContent = recordingHere ? 'Recording · Finish' : 'Teach Mode'
    teachBtn.disabled = isGhost || busyElsewhere
    if (ghostBtn) ghostBtn.disabled = recordingHere

    if (isGhost) {
        teachBtn.title = 'Teach Mode is not available in Ghost Mode'
    } else if (recordingHere) {
        teachBtn.title = 'Click to finish recording'
    } else {
        teachBtn.title = 'Teach LightSail a task by doing it once'
    }

    if (!teachHint) return
    if (recordingHere) {
        teachHint.textContent = 'Show your task or turn on Microphone to describe it. Gemini analyzes screenshots of the tabs you use and any audio you enable. Press Done to review.'
    } else if (teachState.state === 'recording') {
        teachHint.textContent = 'Teach Mode is recording in another tab.'
    } else if (teachState.state === 'analyzing') {
        teachHint.textContent = 'Analyzing your last recording — see the Tasks screen.'
    } else {
        teachHint.textContent = ''
    }
}

function setTeachState(state) {
    if (state && state.ok === false) return
    teachState = state || { state: 'idle' }
    renderTeachUI()
}

if (teachBtn && window.teach) {
    teachBtn.addEventListener('click', async () => {
        teachBtn.disabled = true
        try {
            const recordingHere = teachState.state === 'recording' && teachState.isThisTab
            const res = recordingHere ? await window.teach.finish() : await window.teach.start()
            if (res && res.ok === false && teachHint) {
                teachHint.textContent = res.error || 'Could not start Teach Mode.'
            }
        } finally {
            const fresh = await window.teach.getState().catch(() => null)
            setTeachState(fresh)
        }
    })

    teachUploadLink?.addEventListener('click', async () => {
        const res = await window.teach.upload()
        if (res && res.ok === false && !res.canceled && teachHint) {
            teachHint.textContent = res.error || 'Could not upload the recording.'
        }
    })

    window.teach.onState(setTeachState)
    window.teach.getState().then(setTeachState).catch(() => {})

    // Re-evaluate when Ghost Mode toggles (body class changes)
    new MutationObserver(renderTeachUI).observe(document.body, { attributes: true, attributeFilter: ['class'] })
} else if (teachBtn) {
    teachBtn.hidden = true
    if (teachUploadLink) teachUploadLink.hidden = true
}

// ── Bookmarks rail (left) ──────────────────────────────────────────
const railBookmarksEl = document.getElementById('rail-bookmarks')

function mountBookmarkIcon(container, bookmark) {
    const fallback = () => window.lightSailTheme?.mountSiteIcon(container, { url: bookmark.url, label: bookmark.title, size: 22 })
    if (!bookmark.favicon) { fallback(); return }
    const img = document.createElement('img')
    img.className = 'site-icon'
    img.alt = ''
    img.width = img.height = 22
    img.draggable = false
    img.addEventListener('error', () => { img.remove(); fallback() }, { once: true })
    img.src = bookmark.favicon
    container.appendChild(img)
}

function renderRailBookmarks(items) {
    if (!railBookmarksEl) return
    railBookmarksEl.innerHTML = ''
    const list = Array.isArray(items) ? items : []
    if (!list.length) {
        const empty = document.createElement('span')
        empty.className = 'rail-empty'
        empty.title = 'No bookmarks yet — click the ☆ in the address bar to save a page'
        empty.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m8 1.8 1.85 3.86 4.15.55-3.04 2.9.77 4.14L8 11.2l-3.73 2.05.77-4.14L2 6.21l4.15-.55L8 1.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>'
        railBookmarksEl.appendChild(empty)
        return
    }
    for (const bookmark of list) {
        const link = document.createElement('a')
        link.className = 'rail-app'
        link.href = bookmark.url
        link.title = `${bookmark.title}\n${bookmark.url}`
        link.setAttribute('aria-label', bookmark.title)
        link.addEventListener('click', (e) => { e.preventDefault(); openUrl(bookmark.url) })
        railBookmarksEl.appendChild(link)
        mountBookmarkIcon(link, bookmark)
    }
}

if (window.bookmarks) {
    window.bookmarks.list().then(res => renderRailBookmarks(res?.items)).catch(() => renderRailBookmarks([]))
    window.bookmarks.onChanged(renderRailBookmarks)
} else {
    renderRailBookmarks([])
}
