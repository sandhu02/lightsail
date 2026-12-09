const { WebContentsView, BrowserWindow, session, shell } = require('electron')
const { contextMenuFunction } = require('./menus/contextMenu')
const path = require('path')
const { EventEmitter } = require('node:events')
const { _isInternalPage } = require('../utils/_isInternalPage')
const { PAGE_EXTRACT_SCRIPT, PAGE_CAPTURE_WORLD_ID } = require('./ai/features/history_search/pageExtract')

// ERR_ABORTED (-3) just means a newer navigation (link click, redirect, back)
// superseded this load before it finished — normal browser behaviour, not a failure.
function _logLoadError(url, id, err) {
  if (err && (err.errno === -3 || err.code === 'ERR_ABORTED')) return
  console.error(`Failed to load URL ${url} in tab ${id}:`, err)
}

class TabManager extends EventEmitter {
  static instances = new Map() // win.id -> TabManager
  static createWindowFn = null
  static history = null         // shared HistoryManager (set in main.js)
  static pageIndex = null       // shared HistoryIndex: page text for Smart History (set in main.js)

  static forWebContents(webContents) {
    if (!webContents) return null
    const win = BrowserWindow.fromWebContents(webContents)
    if (win && TabManager.instances.has(win.id)) {
      return TabManager.instances.get(win.id)
    }
    for (const manager of TabManager.instances.values()) {
      if (manager.getTabByWebContentsId(webContents.id)) {
        return manager
      }
    }
    return null
  }

  constructor(win) {
    super()
    this.win = win
    this.tabs = new Map()   // tabId -> { view, url, title, favicon, isGhost, isGhostPartition }
    this.activeTabId = null
    this.nextId = 1
    this.sidebarWidth = 220
    this.toolbarHeight = 64
    this.rightInset = 0
    this.bottomInset = 0
    this.cachedWallpaper = null  // set by the first Home page from its saved choice
    this.fullscreenView = null   // tab view currently in HTML fullscreen (e.g. YouTube player)
    this.wasWindowFullScreen = false

    TabManager.instances.set(win.id, this)
    win.on('closed', () => {
      TabManager.instances.delete(win.id)
    })
  }

  openInNewWindow(url, isGhost = false) {
    if (typeof TabManager.createWindowFn === 'function') {
      return TabManager.createWindowFn(url, isGhost)
    }
  }

  getTabUrl(id) {
    return this.tabs.get(id)?.url || ''
  }

  getActiveWebContents() {
    const activeTab = this.tabs.get(this.activeTabId)
    return activeTab?.view?.webContents || null
  }

  getTabByWebContentsId(webContentsId) {
    for (const [id, tab] of this.tabs.entries()) {
      if (tab.view?.webContents?.id === webContentsId) {
        return { id, ...tab }
      }
    }
    return null
  }

  setTabGhostMode(id, isGhost) {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.isGhost = Boolean(isGhost)
    this._send('tab:ghost-mode', { id, isGhost: tab.isGhost })
  }

  _getInternalTabTitle(url) {
    if (url.includes('ControlsScreen.html')) return 'Controls'
    if (url.includes('ProfileScreen.html')) return 'Profile'
    if (url.includes('TasksScreen.html')) return 'Tasks'
    if (url.includes('HistoryScreen.html')) return 'History'
    if (url.includes('BookmarksScreen.html')) return 'Bookmarks'
    return 'New Tab'
  }

  /** Active tab's page, for the shell's bookmark star. */
  getActiveTabInfo() {
    const tab = this.tabs.get(this.activeTabId)
    if (!tab) return null
    const url = tab.view?.webContents?.getURL() || tab.url || ''
    return { id: this.activeTabId, url, title: tab.title || '', favicon: tab.favicon || '', isGhost: Boolean(tab.isGhost) }
  }

  // ── Single-instance internal pages (Controls, History, Bookmarks, Tasks, Profile) ──

  /** File name of a single-instance internal page, or null (web pages and Home can repeat). */
  _internalPageKey(url) {
    if (typeof url !== 'string' || !url.startsWith('file://')) return null
    const clean = url.split(/[?#]/)[0]
    const name = clean.slice(clean.lastIndexOf('/') + 1)
    if (!name || name === 'HomeScreen.html' || name === 'index.html') return null
    return name
  }

  _findInternalTab(key, exceptId = null) {
    if (!key) return null
    for (const [id, tab] of this.tabs) {
      if (id === exceptId) continue
      const current = tab.view?.webContents?.getURL() || tab.url
      if (this._internalPageKey(current) === key || this._internalPageKey(tab.url) === key) return id
    }
    return null
  }

  /** Switch to an already-open internal page; follow a #section in the requested URL. */
  _focusInternalTab(id, requestedUrl) {
    this.switchTab(id)
    const hash = requestedUrl.split('#')[1] || ''
    const view = this.tabs.get(id)?.view
    if (!hash || !view) return
    const currentHash = view.webContents.getURL().split('#')[1] || ''
    if (currentHash !== hash) {
      view.webContents.loadURL(requestedUrl).catch(err => _logLoadError(requestedUrl, id, err))
    }
  }

  _recordHistory(id, view, url) {
    const tab = this.tabs.get(id)
    if (!TabManager.history || !tab || tab.isGhost || tab.isGhostPartition) return
    if (tab.view !== view || _isInternalPage(url)) return
    TabManager.history.recordVisit({ webContentsId: view.webContents.id, url })
  }

  /** Read the page's description + readable text into the history index (never Ghost tabs). */
  async _capturePageText(id, view) {
    const index = TabManager.pageIndex
    const tab = this.tabs.get(id)
    if (!index || !tab || tab.view !== view || tab.isGhost || tab.isGhostPartition) return
    const wc = view.webContents
    if (wc.isDestroyed()) return
    const url = wc.getURL()
    if (_isInternalPage(url) || !index.shouldCapture(url)) return
    try {
      const page = await wc.executeJavaScriptInIsolatedWorld(PAGE_CAPTURE_WORLD_ID, [{ code: PAGE_EXTRACT_SCRIPT }])
      if (!page || page.skip || wc.isDestroyed() || wc.getURL() !== url) return
      const current = this.tabs.get(id)
      if (!current || current.view !== view || current.isGhost || current.isGhostPartition) return
      index.capture({ url, title: wc.getTitle(), description: page.description, text: page.text })
    } catch (_) {
      // Page navigated or closed mid-read
    }
  }

  _attachViewEvents(id, view) {
    const notifyLoading = loading => {
      if (this.tabs.get(id)?.view === view) this._send('tab:loading', { id, loading })
    }
    view.webContents.on('did-start-loading', () => notifyLoading(true))
    view.webContents.on('did-stop-loading', () => notifyLoading(false))
    view.webContents.on('render-process-gone', () => notifyLoading(false))

    // Page text for Smart History: wait for late-rendering content, then read it once
    let captureTimer = null
    const scheduleCapture = delay => {
      clearTimeout(captureTimer)
      captureTimer = setTimeout(() => this._capturePageText(id, view), delay)
    }
    view.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) clearTimeout(captureTimer)
    })
    view.webContents.on('did-finish-load', () => scheduleCapture(1500))
    view.webContents.on('destroyed', () => clearTimeout(captureTimer))

    view.webContents.on('context-menu', (e, params) => {
      contextMenuFunction(this.win, view.webContents, params, this, id)
    })

    view.webContents.setWindowOpenHandler((details) => {
      const targetUrl = details.url
      if (targetUrl && targetUrl !== 'about:blank') {
        if (targetUrl.startsWith('mailto:')) {
          shell.openExternal(targetUrl).catch(() => {})
          return { action: 'deny' }
        }
        const currentTab = this.tabs.get(id)
        const isGhost = Boolean(currentTab?.isGhost)
        const childId = this.createTab(targetUrl, isGhost, true)
        this.emit('tab-opened-from', id, childId)
      }
      return { action: 'deny' }
    })

    view.webContents.on('page-title-updated', (_, title) => {
      const currentUrl = view.webContents.getURL()

      const displayTitle = _isInternalPage(currentUrl)
        ? this._getInternalTabTitle(currentUrl)
        : title

      const tab = this.tabs.get(id)
      if (tab) tab.title = displayTitle

      if (!_isInternalPage(currentUrl) && tab && !tab.isGhost && !tab.isGhostPartition) {
        TabManager.history?.updateTitle({ webContentsId: view.webContents.id, url: currentUrl, title })
      }

      this._send('tab:title', { id, title: displayTitle })
    })

    view.webContents.on('did-navigate', (_, url) => {
      const isInternalPage = _isInternalPage(url)
      const displayUrl = isInternalPage ? '' : url
      
      const tab = this.tabs.get(id)
      if (tab) {
        tab.url = url
        if (isInternalPage) tab.favicon = ''
      }
      
      this._send('tab:url', { id, url: displayUrl })
      if (isInternalPage) {
        this._send('tab:favicon', { id, favicon: '' })
      }
      this._recordHistory(id, view, url)
    })

    // Single-page apps (YouTube, Gmail…) change URL without a full navigation
    view.webContents.on('did-navigate-in-page', (_, url, isMainFrame) => {
      if (!isMainFrame || _isInternalPage(url)) return
      const tab = this.tabs.get(id)
      if (tab && tab.view === view) {
        tab.url = url
        this._send('tab:url', { id, url })
      }
      this._recordHistory(id, view, url)
      scheduleCapture(2500)
    })

    // HTML fullscreen (video players): the view normally sits below the toolbar, so
    // stretch it over the whole window and put the window itself into fullscreen.
    view.webContents.on('enter-html-full-screen', () => {
      if (this.win.isDestroyed()) return
      this.wasWindowFullScreen = this.win.isFullScreen()
      this.fullscreenView = view
      this.win.contentView.addChildView(view) // re-adding moves it to the top
      if (!this.wasWindowFullScreen) this.win.setFullScreen(true)
      this._resizeView(view)
    })

    view.webContents.on('leave-html-full-screen', () => {
      this._exitHtmlFullscreen(view)
    })

    view.webContents.on('page-favicon-updated', (_, favicons) => {
      const tab = this.tabs.get(id)
      if (tab) tab.favicon = favicons[0] || ''
      this._send('tab:favicon', { id, favicon: favicons[0] })
    })

    // Intercept in-page navigation (e.g. search form submit or link click)
    // to guarantee that partition isolation matches the ghost state
    view.webContents.on('will-navigate', (event, targetUrl) => {
      const tab = this.tabs.get(id)
      if (!tab) return
      // Internal pages are single-instance: a link to one that's already open switches to it
      const existingId = this._findInternalTab(this._internalPageKey(targetUrl), id)
      if (existingId !== null) {
        event.preventDefault()
        this._focusInternalTab(existingId, targetUrl)
        return
      }
      const isInternal = _isInternalPage(targetUrl)
      const wantsGhost = Boolean(tab.isGhost)
      if (!isInternal && Boolean(tab.isGhostPartition) !== wantsGhost) {
        event.preventDefault()
        this.navigateTab(id, targetUrl)
      }
    })
  }

  _createView(id, isGhost = false) {
    const webPreferences = {
      preload: path.join(__dirname, '../preload/viewPreload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }

    if (isGhost) {
      // In-memory partition specific to this tab (no persist: prefix)
      // Ensures complete isolation: no saved accounts, cookies or history
      webPreferences.partition = `ghost-tab-${id}`
    }

    const view = new WebContentsView({ webPreferences })
    this._attachViewEvents(id, view)
    return view
  }

  _swapTabView(id, wantsGhost) {
    const tab = this.tabs.get(id)
    if (!tab) return null

    const oldView = tab.view
    const newView = this._createView(id, wantsGhost)

    this.win.contentView.addChildView(newView)
    this._resizeView(newView)
    newView.setVisible(this.activeTabId === id)

    tab.view = newView
    tab.isGhostPartition = wantsGhost

    if (oldView) {
      this.win.contentView.removeChildView(oldView)
      try {
        oldView.webContents.destroy()
      } catch (err) {
        console.error(`Failed to destroy previous view for tab ${id}:`, err)
      }
    }

    return newView
  }

  getHomeUrl() {
    const absolutePath = path.join(__dirname, '../../src/renderer/components/HomeScreen.html').replace(/\\/g, '/')
    return `file://${absolutePath}`
  }

  async navigateTab(id, url) {
    const tab = this.tabs.get(id)
    if (!tab) return

    const isInternal = _isInternalPage(url)
    const wantsGhost = Boolean(tab.isGhost)

    const existingId = this._findInternalTab(this._internalPageKey(url), id)
    if (existingId !== null) {
      this._focusInternalTab(existingId, url)
      return
    }

    // When navigating to external pages, ensure the session partition matches ghost mode
    if (!isInternal && Boolean(tab.isGhostPartition) !== wantsGhost) {
      const wasAtHome = _isInternalPage(tab.url) || tab.url.includes('HomeScreen.html')
      const newView = this._swapTabView(id, wantsGhost)
      if (wasAtHome) {
        try {
          await newView.webContents.loadURL(this.getHomeUrl())
        } catch (_) {}
      }
    }

    try {
      await tab.view.webContents.loadURL(url)
    } catch (err) {
      _logLoadError(url, id, err)
    }
  }

  goBack(id) {
    const tab = this.tabs.get(id)
    const history = tab?.view?.webContents.navigationHistory
    if (history?.canGoBack()) {
      history.goBack()
    } else if (tab && !_isInternalPage(tab.url)) {
      this.navigateTab(id, this.getHomeUrl())
    }
  }

  goForward(id) {
    const history = this.tabs.get(id)?.view?.webContents.navigationHistory
    if (history?.canGoForward()) {
      history.goForward()
    }
  }

  createTab(targetUrl = 'src/renderer/components/HomeScreen.html', isGhost = false, activate = true) {
    let finalUrl = targetUrl
    let isInternal = false

    if (!targetUrl || targetUrl === 'src/renderer/components/HomeScreen.html') {
      finalUrl = this.getHomeUrl()
      isInternal = true
    } else if (typeof targetUrl === 'string' && (targetUrl.startsWith('http://') || targetUrl.startsWith('https://') || targetUrl.startsWith('file://'))) {
      finalUrl = targetUrl
      isInternal = _isInternalPage(finalUrl)
    } else {
      const absolutePath = path.join(__dirname, '../../', targetUrl).replace(/\\/g, '/')
      finalUrl = `file://${absolutePath}`
      isInternal = _isInternalPage(finalUrl)
    }

    // Internal pages (Controls, History…) are single-instance: switch to the open one
    const existingId = this._findInternalTab(this._internalPageKey(finalUrl))
    if (existingId !== null) {
      this._focusInternalTab(existingId, finalUrl)
      return existingId
    }

    const id = this.nextId++
    const wantsGhost = Boolean(isGhost)
    const view = this._createView(id, wantsGhost)

    this.win.contentView.addChildView(view)
    this._resizeView(view)

    const initialTitle = isInternal ? this._getInternalTabTitle(finalUrl) : 'New Tab'

    this.tabs.set(id, { 
      view, 
      url: finalUrl, 
      title: initialTitle, 
      favicon: '', 
      isGhost: wantsGhost, 
      isGhostPartition: wantsGhost 
    })

    this._send('tab:created', { id, url: finalUrl })
    view.webContents.loadURL(finalUrl).catch(err => _logLoadError(finalUrl, id, err))
    if (activate) {
      this.switchTab(id)
    } else {
      view.setVisible(false)
    }

    if (wantsGhost) {
      this._send('tab:ghost-mode', { id, isGhost: true })
    }
    return id
  }

  switchTab(id) {
    // Leaving a fullscreen video's tab ends its fullscreen
    if (this.fullscreenView && this.fullscreenView !== this.tabs.get(id)?.view) {
      const fsView = this.fullscreenView
      this._exitHtmlFullscreen(fsView)
      fsView.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen()', true).catch(() => {})
    }
    for (const [tabId, { view }] of this.tabs) {
      view.setVisible(tabId === id)
    }
    this.activeTabId = id
    this._resizeView(this.tabs.get(id)?.view)

    const url = this.getTabUrl(id);
    const displayUrl = _isInternalPage(url) ? '' : url
    const tab = this.tabs.get(id)
    if (tab) tab.url = url

    this._send('tab:switched', { id, url: displayUrl, isGhost: Boolean(tab?.isGhost), loading: Boolean(tab?.view.webContents.isLoading()) })
    this.emit('active-tab-changed', id)
  }

  closeTab(id) {
    const tab = this.tabs.get(id)
    if (!tab) return

    // Clean up ghost session storage if tab was in ghost mode
    if (tab.isGhost || tab.isGhostPartition) {
      try {
        const ghostSession = session.fromPartition(`ghost-tab-${id}`)
        ghostSession.clearStorageData().catch(() => {})
      } catch (err) {
        console.error(`Error clearing storage for ghost tab ${id}:`, err)
      }
    }

    TabManager.history?.forgetTab(tab.view.webContents.id)
    this.win.contentView.removeChildView(tab.view)
    tab.view.webContents.destroy()
    this.tabs.delete(id)
    this._exitHtmlFullscreen(tab.view)

    if (this.tabs.size === 0) {
      this.createTab()  // always keep at least one tab
    } else if (this.activeTabId === id) {
      const lastId = [...this.tabs.keys()].at(-1)
      this.switchTab(lastId)
    }
    this._send('tab:closed', { id })
  }

  _exitHtmlFullscreen(view) {
    if (this.fullscreenView !== view) return
    this.fullscreenView = null
    if (this.win.isDestroyed()) return
    if (!this.wasWindowFullScreen && this.win.isFullScreen()) this.win.setFullScreen(false)
    for (const { view: v } of this.tabs.values()) this._resizeView(v)
  }

  _resizeView(view) {
    if (!view || this.win.isDestroyed()) return
    const bounds = this.win.getContentBounds()
    if (view === this.fullscreenView) {
      view.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height })
      return
    }
    const bottomInset = this.bottomInset || 0
    view.setBounds({
        x: this.sidebarWidth,
        y: this.toolbarHeight,
        width: Math.max(0, bounds.width - this.sidebarWidth - this.rightInset),
        height: Math.max(0, bounds.height - this.toolbarHeight - bottomInset)
    })
  }

  updateLayout(layout = {}) {
    const sidebarWidth = Number(layout.sidebarWidth)
    const toolbarHeight = Number(layout.toolbarHeight)
    const rightInset = Number(layout.rightInset)
    const bottomInset = Number(layout.bottomInset)

    if (Number.isFinite(sidebarWidth) && sidebarWidth >= 0) {
      this.sidebarWidth = sidebarWidth
    }

    if (Number.isFinite(toolbarHeight) && toolbarHeight >= 0) {
      this.toolbarHeight = toolbarHeight
    }

    if (Number.isFinite(rightInset) && rightInset >= 0) {
      this.rightInset = rightInset
    }

    if (Number.isFinite(bottomInset) && bottomInset >= 0) {
      this.bottomInset = bottomInset
    }

    this._resizeView(this.tabs.get(this.activeTabId)?.view)
  }

  _send(channel, data) {
    this.win.webContents.send(channel, data)
  }
}

module.exports = TabManager