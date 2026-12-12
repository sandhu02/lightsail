const chromeEl = document.getElementById('chrome')
const tabsEl = document.getElementById('tabs-container')
const toolbarEl = document.getElementById('toolbar')
const bookmarksBtn = document.getElementById('bookmarks-btn')
const bookmarkStarBtn = document.getElementById('bookmark-star')
const downloadBtn = document.getElementById('download')
const profileBtn = document.getElementById('profile')
const askAiBtn = document.getElementById('ask-ai')
const appRoot = document.getElementById('app')
const askAiPanel = document.getElementById('ask-ai-panel')
const askAiResizeHandle = document.getElementById('ask-ai-resize-handle')
const askAiTitle = document.getElementById('ask-ai-title')
const askAiCloseBtn = document.getElementById('ask-ai-close')
const askAiMessagesEl = document.getElementById('ask-ai-messages')
const askAiForm = document.getElementById('ask-ai-form')
const askAiInput = document.getElementById('ask-ai-input')
const askAiSendBtn = document.getElementById('ask-ai-send')
const autoNavToggleBtn = document.getElementById('auto-nav-toggle')
const agentStopBtn = document.getElementById('agent-stop-btn')
const askAiVoiceBtn = document.getElementById('ask-ai-voice-btn')
const DEFAULT_FAVICON = '../../assets/icons/tab-default.svg'
const HISTORY_SCREEN_PATH = 'src/renderer/components/HistoryScreen.html'
const BOOKMARKS_SCREEN_PATH = 'src/renderer/components/BookmarksScreen.html'
const PROFILE_SCREEN_PATH = 'src/renderer/components/ProfileScreen.html'
const teachBarEl = document.getElementById('teach-bar')

let activeTabId = null
let askAiLoading = false
let autoNavMode = false
const DEFAULT_ASK_AI_WIDTH = 360
const MIN_ASK_AI_WIDTH = 300
const MAX_ASK_AI_WIDTH = 720

// ── Platform + window chrome ──
const platform = window.windowChrome?.platform || 'win32'
document.documentElement.classList.add(`platform-${platform}`)

function syncTitleBarColors() {
  if (!window.windowChrome?.setTitleBarColors) return
  const styles = getComputedStyle(document.documentElement)
  window.windowChrome.setTitleBarColors({
    color: styles.getPropertyValue('--bg').trim(),
    symbolColor: styles.getPropertyValue('--text-secondary').trim()
  })
}
syncTitleBarColors()
window.lightSailTheme?.onChange(syncTitleBarColors)
window.lightSailTheme?.mountLogo(document.getElementById('omnibox-logo'))

let lastLayout = ''
const pageViewport = document.getElementById('viewport')

function sendLayoutBounds() {
  if (!window.tabs?.updateLayout || !chromeEl) return
  const layout = {
    // Tabs run across the top now, so the page view spans the full width
    sidebarWidth: 0,
    // Tab strip + toolbar + the optional Teach Mode bar all live inside #chrome
    toolbarHeight: Math.round(chromeEl.getBoundingClientRect().height),
    rightInset: Math.max(0, Math.round(appRoot.clientWidth - pageViewport.getBoundingClientRect().width))
  }
  const key = JSON.stringify(layout)
  if (key === lastLayout) return
  lastLayout = key
  window.tabs.updateLayout(layout)
}

const viewportObserver = new ResizeObserver(sendLayoutBounds)
viewportObserver.observe(pageViewport)
viewportObserver.observe(chromeEl)

function setAskAiWidth(width) {
  const availableWidth = appRoot.clientWidth - 320
  const maxWidth = Math.max(MIN_ASK_AI_WIDTH, Math.min(MAX_ASK_AI_WIDTH, availableWidth))
  const clampedWidth = Math.round(Math.max(MIN_ASK_AI_WIDTH, Math.min(maxWidth, width)))
  appRoot.style.setProperty('--ask-ai-width', `${clampedWidth}px`)
  askAiResizeHandle?.setAttribute('aria-valuenow', String(clampedWidth))
  askAiResizeHandle?.setAttribute('aria-valuemax', String(Math.round(maxWidth)))
  sendLayoutBounds()
}

function withFallbackFavicon(favicon) {
  return favicon || DEFAULT_FAVICON
}

function attachFaviconFallback(imgEl) {
  if (!imgEl) return
  imgEl.addEventListener('error', () => {
    if (imgEl.getAttribute('src') !== DEFAULT_FAVICON) {
      imgEl.setAttribute('src', DEFAULT_FAVICON)
    }
  })
}

function renderTab(id, title = 'New Tab', favicon = DEFAULT_FAVICON) {
  const existing = document.getElementById(`tab-${id}`)
  if (existing) return

  const tab = document.createElement('div')
  tab.className = 'tab'
  tab.id = `tab-${id}`
  tab.innerHTML = `
    <div class="tab-favicon-wrapper">
      <img class="favicon" src="${withFallbackFavicon(favicon)}" />
      <span class="ghost-badge-indicator" title="Ghost Tab (Private)">
        <svg class="ghost-badge-icon" width="7" height="7" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z"/>
        </svg>
      </span>
    </div>
    <span class="title"></span>
    <button class="close-btn" aria-label="Close tab" title="Close tab">
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
    </button>
  `
  tab.setAttribute('role', 'tab')
  setTabTitle(tab, title)
  attachFaviconFallback(tab.querySelector('.favicon'))

  tab.addEventListener('click', () => window.tabs.switch(id))
  // Middle-click closes, like every other browser
  tab.addEventListener('auxclick', e => {
    if (e.button === 1) { e.preventDefault(); window.tabs.close(id) }
  })
  tab.querySelector('.close-btn').addEventListener('click', e => {
    e.stopPropagation()
    window.tabs.close(id)
  })

  tabsEl.appendChild(tab)
  tabResizeObserver?.observe(tab)
}

function setTabTitle(tabEl, title) {
  const titleEl = tabEl?.querySelector('.title')
  if (!titleEl) return
  titleEl.textContent = title
  tabEl.title = title
}

// Tabs shrink as more open; below ~96px they collapse to just the favicon.
// Measure the border box: the classes change padding, so the content box would
// cross the threshold again and make the strip flicker between the two layouts.
const tabResizeObserver = window.ResizeObserver
  ? new ResizeObserver(entries => {
      for (const entry of entries) {
        const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.offsetWidth
        entry.target.classList.toggle('is-narrow', width < 96)
        entry.target.classList.toggle('is-tiny', width < 56)
      }
    })
  : null

// Vertical mouse wheels scroll the tab strip sideways
tabsEl.addEventListener('wheel', event => {
  if (tabsEl.scrollWidth <= tabsEl.clientWidth) return
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (!delta) return
  event.preventDefault()
  tabsEl.scrollLeft += event.deltaMode === 1 ? delta * 40 : delta
}, { passive: false })

function scrollTabIntoView(tabEl) {
  // Only the strip scrolls; scrollIntoView would also nudge #chrome / the window.
  if (!tabEl) return
  const strip = tabsEl.getBoundingClientRect()
  const rect = tabEl.getBoundingClientRect()
  if (rect.left < strip.left) {
    tabsEl.scrollLeft -= strip.left - rect.left
  } else if (rect.right > strip.right) {
    tabsEl.scrollLeft += rect.right - strip.right
  }
}

document.getElementById('new-tab').addEventListener('click', () => window.tabs.create())
document.getElementById('back').addEventListener('click', () => activeTabId && window.tabs.back(activeTabId))
document.getElementById('forward').addEventListener('click', () => activeTabId && window.tabs.forward(activeTabId))
const reloadButton = document.getElementById('reload')
function showLoading(loading) {
  reloadButton.classList.toggle('is-loading', loading)
  reloadButton.setAttribute('aria-busy', String(loading))
}
window.tabs.on('tab:loading', ({ id, loading }) => {
  if (id === activeTabId) showLoading(loading)
})
reloadButton.addEventListener('click', () => activeTabId && window.tabs.reload(activeTabId))
// Internal pages are single-instance — main switches to an open one instead of duplicating it
downloadBtn?.addEventListener('click', () => window.tabs.create(`${HISTORY_SCREEN_PATH}#downloads`))
bookmarksBtn?.addEventListener('click', () => window.tabs.create(BOOKMARKS_SCREEN_PATH))
profileBtn?.addEventListener('click', () => window.tabs.create(PROFILE_SCREEN_PATH))
window.addEventListener('lightsail:layout-changed', () => {
  requestAnimationFrame(sendLayoutBounds)
})

document.getElementById('address-bar').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const parsedUrl = window.lightSailSearch?.resolve(e.target.value) ?? window.tabs.addressBarSearch(e.target.value)
    if (!parsedUrl) return
    window.tabs.navigate(activeTabId, parsedUrl)
  }
})

function setAskAiOpen(isOpen) {
  appRoot.classList.toggle('ask-ai-open', isOpen)
  askAiPanel.inert = !isOpen
  askAiPanel.setAttribute('aria-hidden', String(!isOpen))
  askAiBtn.setAttribute('aria-expanded', String(isOpen))
  if (isOpen) {
    setAskAiWidth(askAiPanel.getBoundingClientRect().width || DEFAULT_ASK_AI_WIDTH)
    askAiInput?.focus({ preventScroll: true })
  } else {
    if (window.voiceInputManager?.isListening()) {
      window.voiceInputManager.cancel()
    }
    askAiBtn.focus({ preventScroll: true })
  }
  sendLayoutBounds()
}

askAiPanel.addEventListener('transitionend', sendLayoutBounds)
askAiResizeHandle?.addEventListener('pointerdown', event => {
  if (event.button !== 0) return
  event.preventDefault()
  askAiResizeHandle.setPointerCapture(event.pointerId)
  appRoot.classList.add('ask-ai-resizing')
})

askAiResizeHandle?.addEventListener('pointermove', event => {
  if (appRoot.classList.contains('ask-ai-resizing')) {
    setAskAiWidth(askAiPanel.getBoundingClientRect().right - event.clientX)
  }
})

function finishAskAiResize() {
  if (!appRoot.classList.contains('ask-ai-resizing')) return
  appRoot.classList.remove('ask-ai-resizing')
  sendLayoutBounds()
}

askAiResizeHandle?.addEventListener('pointerup', finishAskAiResize)
askAiResizeHandle?.addEventListener('pointercancel', finishAskAiResize)
askAiResizeHandle?.addEventListener('lostpointercapture', finishAskAiResize)

window.addEventListener('resize', () => {
  if (appRoot.classList.contains('ask-ai-open')) {
    setAskAiWidth(askAiPanel.getBoundingClientRect().width)
  } else {
    sendLayoutBounds()
  }
})

askAiResizeHandle?.addEventListener('keydown', event => {
  const currentWidth = askAiPanel.getBoundingClientRect().width || DEFAULT_ASK_AI_WIDTH
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    setAskAiWidth(currentWidth + (event.key === 'ArrowLeft' ? 20 : -20))
  } else if (event.key === 'Home') {
    event.preventDefault()
    setAskAiWidth(MIN_ASK_AI_WIDTH)
  } else if (event.key === 'End') {
    event.preventDefault()
    setAskAiWidth(MAX_ASK_AI_WIDTH)
  }
})

function appendAskAiMessage(role, text) {
  if (!askAiMessagesEl) return
  const empty = askAiMessagesEl.querySelector('.ask-ai-empty')
  if (empty) empty.remove()

  const message = document.createElement('div')
  message.className = `ai-message ${role}`
  message.textContent = text
  askAiMessagesEl.appendChild(message)
  askAiMessagesEl.scrollTop = askAiMessagesEl.scrollHeight
  return message
}

function setAskAiLoading(isLoading) {
  askAiLoading = isLoading
  if (askAiSendBtn) {
    askAiSendBtn.disabled = isLoading || (autoNavMode && window.autoNavClient?.isRunning())
    askAiSendBtn.textContent = isLoading ? 'Sending...' : (autoNavMode ? 'Run' : 'Send')
  }
}

function setAutoNavMode(isEnabled) {
  autoNavMode = isEnabled
  appRoot.classList.toggle('auto-nav-mode', isEnabled)
  if (askAiTitle) askAiTitle.textContent = isEnabled ? 'Auto Navigate' : 'Ask AI'
  autoNavToggleBtn?.setAttribute('aria-pressed', String(isEnabled))
  autoNavToggleBtn?.setAttribute('title', isEnabled ? 'Switch to Ask AI' : 'Switch to Auto Navigate')
  const emptyMessage = askAiMessagesEl?.querySelector('.ask-ai-empty')
  if (emptyMessage) {
    emptyMessage.textContent = isEnabled
      ? 'Describe a task and the browser will navigate and interact with pages for you.'
      : 'Ask questions about the current page: summarize, explain, or translate content.'
  }
  if (askAiInput && !askAiInput.disabled) {
    askAiInput.placeholder = isEnabled
      ? 'Describe what you want the browser to do...'
      : 'Ask about this page...'
  }
  if (!askAiLoading && askAiSendBtn) {
    askAiSendBtn.textContent = isEnabled ? 'Run' : 'Send'
  }
}

function loadUserFromStorage() {
  const user_id = localStorage.getItem('user_id')
  if (!user_id) return null
  return {
    user_id,
    user_name: localStorage.getItem('user_name') || '-',
    email: localStorage.getItem('email') || '-',
    user_pictre: localStorage.getItem('user_pictre') || ''
  }
}

/** Toolbar avatar: the signed-in user's picture or initials, or the default when signed out (user = null). */
function updateSidebarProfile(user) {
  const profileAvatarEl = document.getElementById('profile-avatar')
  const profileNameEl = document.getElementById('profile-name')
  const profileSubEl = document.getElementById('profile-sub')
  const name = user && user.user_name !== '-' ? user.user_name : ''

  if (profileAvatarEl) {
    if (user?.user_pictre) {
      profileAvatarEl.style.backgroundImage = `url(${JSON.stringify(user.user_pictre)})`
      profileAvatarEl.style.backgroundRepeat = 'no-repeat'
      profileAvatarEl.textContent = ''
    } else {
      profileAvatarEl.style.backgroundImage = ''
      profileAvatarEl.textContent = name ? name.slice(0, 2).toUpperCase() : 'UN'
    }
  }

  if (profileNameEl) profileNameEl.textContent = user ? (name || 'User') : 'Sign In'
  if (profileSubEl) profileSubEl.textContent = user?.email && user.email !== '-' ? user.email : ''
  profileBtn?.setAttribute('title', name ? `${name} — Profile` : 'Profile')
}

askAiBtn?.addEventListener('click', () => setAskAiOpen(!appRoot.classList.contains('ask-ai-open')))
askAiCloseBtn?.addEventListener('click', () => setAskAiOpen(false))
autoNavToggleBtn?.addEventListener('click', () => setAutoNavMode(!autoNavMode))

// ── Voice input wiring ──
askAiVoiceBtn?.addEventListener('click', () => {
  if (window.voiceInputManager) {
    if (window.voiceInputManager.isListening()) {
      window.voiceInputManager.stop()
    } else {
      window.voiceInputManager.start(askAiInput)
    }
  }
})
agentStopBtn?.addEventListener('click', () => window.autoNavClient?.stop())

askAiForm?.addEventListener('submit', async event => {
  event.preventDefault()
  if (askAiLoading || !askAiInput) return
  if (autoNavMode && window.autoNavClient?.isRunning()) return

  const prompt = askAiInput.value.trim()
  if (!prompt) return

  const uid = localStorage.getItem('user_id') || ''
  appendAskAiMessage('user', prompt)
  askAiInput.value = ''
  setAskAiLoading(true)
  try {
    if (autoNavMode) {
      const result = await window.autoNavClient.start(prompt)
      window.autoNavClient.updateStatus(result.status, result.summary, result.error, result.files)
    } else {
      const hint = window.lightSailFiles?.formatHint(prompt) || ''
      const response = await window.askAiClient.ask(prompt + hint, uid)
      const messageEl = appendAskAiMessage('assistant', response.answer || 'No response generated.')
      // Word / Excel export under the answer (auto-saves when the prompt asked for that file)
      if (response.answer && messageEl) {
        window.lightSailFiles?.attachExportActions(messageEl, response.answer, prompt)
        askAiMessagesEl.scrollTop = askAiMessagesEl.scrollHeight
      }
    }
  } catch (error) {
    if (autoNavMode && window.autoNavClient?.updateStatus) {
      window.autoNavClient.updateStatus('error', null, error.message)
    } else if (autoNavMode) {
      appendAskAiMessage('assistant', `Unable to start Auto Navigate: ${error.message}`)
    } else {
      appendAskAiMessage('assistant', `Unable to get response: ${error.message}`)
    }
  } finally {
    setAskAiLoading(false)
  }
})

document.getElementById('google-search')?.addEventListener('click', () => {})

window.tabs.on('tab:created', ({ id }) => renderTab(id))
window.tabs.on('tab:closed', ({ id }) => document.getElementById(`tab-${id}`)?.remove())
window.tabs.on('tab:switched', ({ id, url, isGhost, loading }) => {
  showLoading(Boolean(loading))
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'))
  const activeEl = document.getElementById(`tab-${id}`)
  if (activeEl) {
    activeEl.classList.add('active')
    if (typeof isGhost === 'boolean') {
      activeEl.classList.toggle('ghost-tab', isGhost)
    }
  }
  activeTabId = id
  // Wait a frame so the new active tab has its final (non-narrow) width
  requestAnimationFrame(() => scrollTabIntoView(activeEl))
  document.getElementById('address-bar').value = url
  setActiveUrl(url)
})

window.tabs.on('tab:title', ({ id, title }) => {
  setTabTitle(document.getElementById(`tab-${id}`), title)
})

window.tabs.on('tab:favicon', ({ id, favicon }) => {
  const img = document.querySelector(`#tab-${id} .favicon`)
  if (!img) return
  img.setAttribute('src', withFallbackFavicon(favicon))
})

window.tabs.on('tab:ghost-mode', ({ id, isGhost }) => {
  const tabEl = document.getElementById(`tab-${id}`)
  if (!tabEl) return
  tabEl.classList.toggle('ghost-tab', Boolean(isGhost))
})

window.tabs.on('tab:url', ({ id, url }) => {
  if (id === activeTabId) {
    document.getElementById('address-bar').value = url
    setActiveUrl(url)
  }
})

// Select the whole URL on focus so typing replaces it
document.getElementById('address-bar').addEventListener('focus', e => e.target.select())

// ── Bookmark star (omnibox) ──
let activeUrl = ''
let bookmarkedUrls = new Set()
const bookmarkKey = (url) => String(url || '').split('#')[0]

function renderBookmarkStar() {
  if (!bookmarkStarBtn) return
  const canBookmark = /^https?:\/\//i.test(activeUrl)
  const isSaved = canBookmark && bookmarkedUrls.has(bookmarkKey(activeUrl))
  bookmarkStarBtn.disabled = !canBookmark
  bookmarkStarBtn.classList.toggle('is-bookmarked', isSaved)
  bookmarkStarBtn.setAttribute('aria-pressed', String(isSaved))
  const label = isSaved ? 'Remove bookmark' : 'Bookmark this page'
  bookmarkStarBtn.title = label
  bookmarkStarBtn.setAttribute('aria-label', label)
}

function setActiveUrl(url) {
  activeUrl = url || ''
  renderBookmarkStar()
}

function setBookmarks(items) {
  bookmarkedUrls = new Set((Array.isArray(items) ? items : []).map(b => bookmarkKey(b.url)))
  renderBookmarkStar()
}

bookmarkStarBtn?.addEventListener('click', async () => {
  if (!window.bookmarks) return
  bookmarkStarBtn.disabled = true
  try {
    const res = await window.bookmarks.toggleActive()
    if (res?.ok && Array.isArray(res.items)) setBookmarks(res.items)
  } finally {
    renderBookmarkStar()
  }
})

window.bookmarks?.onChanged(setBookmarks)
window.bookmarks?.list().then(res => setBookmarks(res?.items)).catch(() => {})

// Download ring around the toolbar Downloads button: fills with overall progress, spins while
// a file size is unknown, greys out when paused and flashes green once everything has finished.
const downloadRingBar = downloadBtn?.querySelector('.download-ring-bar')
let downloadRingTimer = null

function formatDownloadSize(bytes) {
  if (!(bytes > 0)) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${parseFloat((bytes / 1024 ** i).toFixed(1))} ${units[i]}`
}

function setDownloadLabel(status) {
  const label = status || 'Downloads'
  downloadBtn.title = label
  downloadBtn.setAttribute('aria-label', status ? `Open downloads. ${status}` : 'Open downloads')
}

function renderDownloadRing(data = {}) {
  if (!downloadBtn || !downloadRingBar) return
  const active = Boolean(data.active)
  const wasActive = downloadBtn.classList.contains('is-downloading')
  const sizeKnown = typeof data.progress === 'number'

  clearTimeout(downloadRingTimer)
  downloadBtn.classList.remove('download-done', 'download-fade')
  downloadBtn.classList.toggle('is-downloading', active)
  downloadBtn.classList.toggle('is-indeterminate', active && !sizeKnown)
  downloadBtn.classList.toggle('is-paused', active && Boolean(data.paused))
  // Unfilled percentage; a 2% minimum keeps a visible dot at the very start
  downloadRingBar.style.strokeDashoffset = active && sizeKnown
    ? String(100 - Math.max(2, data.progress * 100))
    : ''

  if (active) {
    const count = data.count || 1
    const what = count === 1 ? '1 download' : `${count} downloads`
    const amount = sizeKnown
      ? `${Math.floor(data.progress * 100)}% (${formatDownloadSize(data.receivedBytes)} of ${formatDownloadSize(data.totalBytes)})`
      : `${formatDownloadSize(data.receivedBytes)} so far`
    setDownloadLabel(`${what} ${data.paused ? 'paused' : 'in progress'} — ${amount}`)
  } else if (wasActive && data.finished === 'completed') {
    setDownloadLabel('Download complete')
    downloadBtn.classList.add('download-done')
    downloadRingTimer = setTimeout(() => {
      downloadBtn.classList.add('download-fade')
      downloadRingTimer = setTimeout(() => {
        downloadBtn.classList.remove('download-done', 'download-fade')
        setDownloadLabel(null)
      }, 300)
    }, 1400)
  } else {
    setDownloadLabel(null)
  }
}

// Initial state (e.g. a new window mid-download); a live event that arrives first wins
let downloadRingLive = false
window.electronAPI?.on?.('download:indicator', (data) => {
  downloadRingLive = true
  renderDownloadRing(data)
})
window.electronAPI?.getDownloadStatus?.()
  .then(data => { if (!downloadRingLive) renderDownloadRing(data) })
  .catch(() => {})

// A saved Teach Mode task started: show its live steps in the Auto Navigate panel
window.workflowEvents?.onRunStarted((data) => {
  if (!data?.inThisWindow) return
  setAskAiOpen(true)
  setAutoNavMode(true)
  window.autoNavClient?.beginExternalRun()
  appendAskAiMessage('user', `▶ Running task: ${data.name}`)
})

window.addEventListener('load', () => {
  sendLayoutBounds()
  setTimeout(sendLayoutBounds, 50)
})

updateSidebarProfile(loadUserFromStorage())

// Sign-in and sign-out happen on the Profile page, which shares this file:// origin's
// localStorage: its writes arrive here as `storage` events.
const PROFILE_STORAGE_KEYS = ['user_id', 'user_name', 'email', 'user_pictre']
window.addEventListener('storage', event => {
  if (event.key === null || PROFILE_STORAGE_KEYS.includes(event.key)) {
    updateSidebarProfile(loadUserFromStorage())
  }
})