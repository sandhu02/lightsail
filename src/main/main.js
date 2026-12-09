// main.js
const { app, BrowserWindow, Menu, session } = require('electron')
const path = require('path')
const TabManager = require('./TabsManager')
const { DownloadManager } = require('./DownloadManager')
const { HistoryManager } = require('./HistoryManager')
const { BookmarkManager } = require('./BookmarkManager')
const { HistoryIndex } = require('./ai/features/history_search/historyIndex')
const { registerIpcHandlers } = require('./ipcHandlers')
const { applicationMenuFunction } = require('./menus/applicationMenu')

// Enable speech recognition / audio capture in Chromium
app.commandLine.appendSwitch('enable-speech-input')
app.commandLine.appendSwitch('enable-features', 'WebSpeechAPI')

let sharedDownloads = null

async function createLightSailWindow(initialUrl = 'src/renderer/components/HomeScreen.html', isGhost = false) {
  const isMac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: 1200, height: 800,
    minWidth: 640, minHeight: 420,
    icon: path.join(__dirname, '../../assets/images/brand/logo.png'),
    backgroundColor: '#1B1D23',
    // Tabs live in the title bar: hide the native frame and overlay the OS window controls.
    // The shell keeps the overlay colours in sync with the theme via `window:titlebar-colors`.
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 16 } }
      : { titleBarOverlay: { color: '#1B1D23', symbolColor: '#A2A6B1', height: 44 } }),
    webPreferences: { 
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
  })

  // win.webContents.openDevTools({ mode: 'detach' })

  const tabs = new TabManager(win)
  await win.loadFile('src/renderer/index.html')

  win.webContents.setWindowOpenHandler((details) => {
    if (details.url && details.url !== 'about:blank') {
      tabs.createTab(details.url)
    }
    return { action: 'deny' }
  })

  win.on('resize', () => {
    for (const { view } of tabs.tabs.values()) tabs._resizeView(view) 
  })

  tabs.createTab(initialUrl, isGhost)
  return { win, tabs }
}

TabManager.createWindowFn = createLightSailWindow

app.whenReady().then(async () => {
  // Grant microphone permission (voice input) and HTML fullscreen (video players like YouTube).
  const isTeachShell = wc => wc && TabManager.forWebContents(wc)?.win.webContents === wc
  const ALLOWED_PERMISSIONS = ['media', 'microphone', 'audioCapture', 'fullscreen']
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.includes(permission) || (permission === 'display-capture' && isTeachShell(webContents)))
  })

  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    return ALLOWED_PERMISSIONS.includes(permission) || (permission === 'display-capture' && isTeachShell(webContents))
  })

  Menu.setApplicationMenu(applicationMenuFunction())

  sharedDownloads = new DownloadManager(null)
  const history = new HistoryManager()
  const bookmarks = new BookmarkManager()
  const pageIndex = new HistoryIndex({ history, downloads: sharedDownloads })
  TabManager.history = history
  TabManager.pageIndex = pageIndex
  // The index process starts after the first window; the embedding model only loads when there's work
  setTimeout(() => pageIndex.start(), 3000)

  let indexStopped = false
  app.on('before-quit', (event) => {
    history.flush()
    if (indexStopped) return
    // Let the index write its last changes (bounded wait), then quit for real
    indexStopped = true
    event.preventDefault()
    pageIndex.stop().finally(() => app.quit())
  })
  registerIpcHandlers(null, sharedDownloads, { history, bookmarks, pageIndex })

  await createLightSailWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})