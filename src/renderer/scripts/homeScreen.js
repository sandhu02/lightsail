const googleSearchEl = document.getElementById('google-search')
const ghostBtn = document.getElementById('ghost-mode-btn')
const wallpaperLayer = document.getElementById('wallpaper-layer')
const ghostStatusHint = document.getElementById('ghost-status-hint')

function applyWallpaper(wallpaper) {
    if (!wallpaperLayer) return
    const wp = wallpaper || 'home_wallpaper_3.jpg'
    if (wp.startsWith('file://') || wp.startsWith('data:')) {
        wallpaperLayer.style.backgroundImage = `url('${wp}')`
    } else {
        wallpaperLayer.style.backgroundImage = `url('../../../assets/images/${wp}')`
    }
}

function updateGhostUI(isGhost) {
    if (isGhost) {
        document.body.classList.add('ghost-mode-active')
        if (ghostBtn) {
            ghostBtn.setAttribute('aria-pressed', 'true')
            ghostBtn.title = 'Ghost Mode is ON for this tab (Click to disable)'
        }
        if (googleSearchEl) {
            googleSearchEl.placeholder = 'Search Google in Ghost Mode'
        }
        if (ghostStatusHint) {
            ghostStatusHint.textContent = 'Ghost Mode active — history and account data are not saved'
        }
    } else {
        document.body.classList.remove('ghost-mode-active')
        if (ghostBtn) {
            ghostBtn.setAttribute('aria-pressed', 'false')
            ghostBtn.title = 'Ghost Mode is OFF for this tab (Click to enable)'
        }
        if (googleSearchEl) {
            googleSearchEl.placeholder = 'Search Google'
        }
        if (ghostStatusHint) {
            ghostStatusHint.textContent = ''
        }
    }
}

// Initial setup
async function init() {
    let savedWallpaper = localStorage.getItem('lightSail-wallpaper')
    if (window.ghostMode?.getSavedWallpaper) {
        try {
            const serverWp = await window.ghostMode.getSavedWallpaper()
            if (serverWp) savedWallpaper = serverWp
        } catch (_) {}
    }
    applyWallpaper(savedWallpaper || 'home_wallpaper_3.jpg')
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

// Wire ghost toggle button
if (ghostBtn) {
    ghostBtn.addEventListener('click', async () => {
        ghostBtn.disabled = true
        try {
            if (window.ghostMode?.toggle) {
                const res = await window.ghostMode.toggle()
                updateGhostUI(Boolean(res?.isGhost))
            } else {
                const isActive = document.body.classList.toggle('ghost-mode-active')
                updateGhostUI(isActive)
            }
        } catch (err) {
            console.error('Failed to toggle ghost mode:', err)
        } finally {
            ghostBtn.disabled = false
        }
    })
}

// Wire search input
if (googleSearchEl) {
    googleSearchEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            const query = e.target.value.trim()
            if (!query) return
            const targetUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`
            if (window.ghostMode?.navigate) {
                window.ghostMode.navigate(targetUrl)
            } else {
                window.location.href = targetUrl
            }
            e.target.value = ''
        }
    })
}

// Wire the voice button to VoiceInputManager
const voiceBtn = document.querySelector('.voice-btn')
if (voiceBtn && googleSearchEl) {
    voiceBtn.addEventListener('click', () => {
        if (window.voiceInputManager) {
            window.voiceInputManager.start(googleSearchEl)
        }
    })
}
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
        teachHint.textContent = 'Recording — search or open a site and do your task, then press Done in the bar above. Screenshots of this tab are sent to Gemini for analysis.'
    } else if (teachState.state === 'recording') {
        teachHint.textContent = 'Teach Mode is recording in another tab.'
    } else if (teachState.state === 'analyzing') {
        teachHint.textContent = 'Analyzing your last recording — see the Tasks screen.'
    } else if (!isGhost) {
        teachHint.textContent = ''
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
