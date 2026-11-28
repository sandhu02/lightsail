import { CONTROLS_SECTIONS, controlsState, filterInternalPages } from './config.js'
import { sectionRenderers } from './renderers.js'
import { bindAiSettingsSection, bindVoiceSettingsSection, hydrateAiSettingsState } from './aiSettingsController.js'

const navEl = document.getElementById('controls-nav')
const contentEl = document.getElementById('controls-content')
const HISTORY_STORAGE_KEY = 'lightSail-browsing-history'
const DOWNLOADS_STORAGE_KEY = 'lightSail-downloads-history'

let activeSectionId = CONTROLS_SECTIONS[0].id

// 18px line icons per section (stroke = currentColor)
const svg = (body) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
const NAV_ICONS = {
  history: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  downloads: svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14"/>'),
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17.2v.1"/>'),
  appearance: svg('<path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.2-1-1.6-1-2.7 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
  startup: svg('<path d="M5 19c2-6 6-11 14-14-1 8-6 12-12 14"/><path d="M9 15l-2-2"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  bookmarks: svg('<path d="M6 3h12v18l-6-4-6 4V3Z"/>'),
  ai: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/>'),
  'Developer Tools': svg('<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>')
}

function renderNav() {
  navEl.innerHTML = CONTROLS_SECTIONS.map(section => `
    <button
      class="nav-item ${section.id === activeSectionId ? 'active' : ''}"
      data-section-id="${section.id}"
      type="button"
      ${section.id === activeSectionId ? 'aria-current="page"' : ''}
    >
      ${NAV_ICONS[section.id] || ''}
      <span>${section.title}</span>
    </button>
  `).join('')
}

// Theme picker (Appearance) — writes lightSail-theme; every open page re-themes via the storage event
contentEl.addEventListener('click', (event) => {
  const choice = event.target.closest('[data-theme-choice]')
  if (!choice) return
  const value = choice.dataset.themeChoice
  window.lightSailTheme?.set(value)
  controlsState.appearance.theme = value
  contentEl.querySelectorAll('[data-theme-choice]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === value))
  })
})

function renderContent() {
  const section = CONTROLS_SECTIONS.find(item => item.id === activeSectionId)
  const renderSection = sectionRenderers[activeSectionId]
  if (!section || !renderSection) {
    contentEl.innerHTML = '<article class="setting-card"><p>Section unavailable.</p></article>'
    return
  }

  contentEl.innerHTML = renderSection(controlsState)
  if (activeSectionId === 'ai') {
    bindAiSettingsSection(controlsState)
    bindVoiceSettingsSection(controlsState)
  }
}

function onNavClick(event) {
  const target = event.target.closest('[data-section-id]')
  if (!target) return
  activeSectionId = target.dataset.sectionId
  renderNav()
  renderContent()
}

navEl.addEventListener('click', onNavClick)
// Wallpaper cards (Appearance) — Custom opens the file picker, the rest apply immediately
contentEl.addEventListener('click', (event) => {
  const wallpaperCard = event.target.closest('[data-wallpaper]')
  if (!wallpaperCard) return
  const value = wallpaperCard.dataset.wallpaper
  if (value === 'custom') {
    document.getElementById('custom-wallpaper-input')?.click()
    return
  }
  localStorage.setItem('lightSail-wallpaper', value)
  controlsState.appearance.wallpaper = value
  if (window.ghostMode?.syncWallpaper) window.ghostMode.syncWallpaper(value)
  renderContent()
})

contentEl.addEventListener('change', (event) => {
  if (event.target.id === 'custom-wallpaper-input') {
    const file = event.target.files[0];
    if (file) {
      if (file.path) {
        // Electron provides the absolute file path, so we can use file:/// protocol
        const fileUrl = 'file:///' + file.path.replace(/\\/g, '/');
        localStorage.setItem('lightSail-wallpaper', fileUrl);
        controlsState.appearance.wallpaper = fileUrl;
        if (window.ghostMode?.syncWallpaper) window.ghostMode.syncWallpaper(fileUrl);
        renderContent();
      } else {
        // Fallback for non-electron environments
        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            localStorage.setItem('lightSail-wallpaper', e.target.result);
            controlsState.appearance.wallpaper = e.target.result;
            if (window.ghostMode?.syncWallpaper) window.ghostMode.syncWallpaper(e.target.result);
            renderContent();
          } catch(err) {
            alert('Image too large to save to local storage.');
          }
        };
        reader.readAsDataURL(file);
      }
    } else {
      renderContent();
    }
  }
})

contentEl.addEventListener('click', (event) => {
  if (event.target.id === 'clear-history-button') {
    controlsState.history = []
    clearHistoryFromLocalStorage()
    renderContent()
  } else if (event.target.id === 'clear-downloads-button') {
    controlsState.downloads = []
    clearDownloadsFromLocalStorage()
    if (window.downloads?.clearHistory) {
      window.downloads.clearHistory()
    }
    renderContent()
  } else if (event.target.classList.contains('download-show-button')) {
    const savePath = event.target.dataset.savePath
    if (savePath && window.downloads?.showFile) {
      window.downloads.showFile(savePath)
    }
  } else if (event.target.classList.contains('download-pause-button')) {
    const downloadId = event.target.dataset.downloadId
    if (downloadId && window.downloads?.pause) {
      window.downloads.pause(downloadId)
    }
  } else if (event.target.classList.contains('download-resume-button')) {
    const downloadId = event.target.dataset.downloadId
    if (downloadId && window.downloads?.resume) {
      window.downloads.resume(downloadId)
    }
  } else if (event.target.classList.contains('download-cancel-button')) {
    const downloadId = event.target.dataset.downloadId
    if (downloadId && window.downloads?.cancel) {
      window.downloads.cancel(downloadId)
    }
  }
})

function loadHistoryFromLocalStorage() {
  const raw = localStorage.getItem(HISTORY_STORAGE_KEY)
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(entry => entry && typeof entry.url === 'string')
  } catch (error) {
    console.error('Invalid saved browsing history:', error)
    return []
  }
}

function saveHistoryToLocalStorage(history) {
  localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history))
}

function clearHistoryFromLocalStorage() {
  localStorage.removeItem(HISTORY_STORAGE_KEY)
}

function mergeHistory(savedHistory, liveHistory) {
  const combined = [...savedHistory, ...liveHistory]
    .filter(entry => entry && typeof entry.url === 'string')
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))

  const seen = new Map()
  for (const entry of combined) {
    const key = `${entry.url}|${entry.title || ''}`
    if (!seen.has(key)) seen.set(key, entry)
  }

  return Array.from(seen.values()).slice(0, 200)
}

async function hydrateHistoryState(state) {
  const savedHistory = loadHistoryFromLocalStorage()
  state.history = savedHistory

  if (!window.internal?.getBrowsingHistory) return

  try {
    const liveHistory = await window.internal.getBrowsingHistory()
    const filteredLiveHistory = filterInternalPages(liveHistory)
    const mergedHistory = mergeHistory(savedHistory, filteredLiveHistory)
    state.history = mergedHistory
    saveHistoryToLocalStorage(mergedHistory)
  } catch (error) {
    console.error('Failed to load history:', error)
  }
}

function loadDownloadsFromLocalStorage() {
  const raw = localStorage.getItem(DOWNLOADS_STORAGE_KEY)
  if (!raw) return []

  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(entry => entry && typeof entry.file === 'string')
  } catch (error) {
    console.error('Invalid saved downloads history:', error)
    return []
  }
}

function saveDownloadsToLocalStorage(downloads) {
  localStorage.setItem(DOWNLOADS_STORAGE_KEY, JSON.stringify(downloads))
}

function clearDownloadsFromLocalStorage() {
  localStorage.removeItem(DOWNLOADS_STORAGE_KEY)
}

async function hydrateDownloadsState(state) {
  const savedDownloads = loadDownloadsFromLocalStorage()
  state.downloads = savedDownloads

  if (!window.downloads?.getHistory) return

  try {
    const history = await window.downloads.getHistory()
    if (Array.isArray(history) && history.length) {
      state.downloads = history
      saveDownloadsToLocalStorage(history)
    }
  } catch (error) {
    console.error('Failed to load downloads:', error)
  }
}

async function hydrateActiveDownloadsState(state) {
  if (!window.downloads?.getActive) return

  try {
    const active = await window.downloads.getActive()
    state.activeDownloads = active || []
  } catch (error) {
    console.error('Failed to load active downloads:', error)
    state.activeDownloads = []
  }
}

async function init() {
  await hydrateAiSettingsState(controlsState)
  await hydrateHistoryState(controlsState)
  await hydrateDownloadsState(controlsState)
  await hydrateActiveDownloadsState(controlsState)

  renderNav()
  renderContent()

  // Listen for download events
  if (window.electronAPI?.on) {
    window.electronAPI.on('download:started', (download) => {
      controlsState.activeDownloads.push(download)
      if (activeSectionId === 'downloads') renderContent()
    })

    window.electronAPI.on('download:progress', (progress) => {
      const download = controlsState.activeDownloads.find(d => d.id === progress.id)
      if (download) {
        download.receivedBytes = progress.receivedBytes
        download.totalBytes = progress.totalBytes
        download.state = progress.state
        if (activeSectionId === 'downloads') renderContent()
      }
    })

    window.electronAPI.on('download:finished', (finished) => {
      controlsState.activeDownloads = controlsState.activeDownloads.filter(d => d.id !== finished.id)
      if (finished.state === 'completed') {
        // Refresh downloads history
        hydrateDownloadsState(controlsState).then(() => {
          if (activeSectionId === 'downloads') renderContent()
        })
      } else if (activeSectionId === 'downloads') {
        renderContent()
      }
    })
  }
}

init()
