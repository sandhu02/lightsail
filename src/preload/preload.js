// preload.js
const { contextBridge, ipcRenderer } = require('electron')
// const { addressBarSearchAlgorithm } = require('../utils/address_bar_search_algorithms')

// Algorithm function (can be imported from a file if needed)
function addressBarSearchAlgorithm(url) {
  if (!url.startsWith('http') && !url.startsWith('https:')) {
    if (url.includes('.')) {
      return 'https://' + url
    }
    return 'https://www.google.com/search?q=' + encodeURIComponent(url)
  }
  return url
}

contextBridge.exposeInMainWorld('tabs', {
  create:   (url)      => ipcRenderer.send('tab:create', url),
  close:    (id)       => ipcRenderer.send('tab:close', id),
  switch:   (id)       => ipcRenderer.send('tab:switch', id),
  navigate: (id, url)  => ipcRenderer.send('tab:navigate', { id, url }),
  back:     (id)       => ipcRenderer.send('tab:back', id),
  forward:  (id)       => ipcRenderer.send('tab:forward', id),
  reload:   (id)       => ipcRenderer.send('tab:reload', id),
  updateLayout: (layout) => ipcRenderer.send('layout:update', layout),
  on: (event, cb)      => ipcRenderer.on(event, (_, data) => cb(data)),
  addressBarSearch:   (url)       => addressBarSearchAlgorithm(url)
})

contextBridge.exposeInMainWorld('windowChrome', {
  platform: process.platform,
  setTitleBarColors: (colors) => ipcRenderer.send('window:titlebar-colors', colors)
})

contextBridge.exposeInMainWorld('ai', {
  ask: (prompt, uid = '') => ipcRenderer.invoke('ai:ask', prompt, uid),
  resetAskSession: () => ipcRenderer.invoke('ai:ask:reset'),
  // Word / Excel export of an AI answer → Downloads; open/show only accept files LightSail generated
  saveDocument: (format, title, content) => ipcRenderer.invoke('ai:document:save', { format, title, content }),
  openDocument: (savePath) => ipcRenderer.invoke('ai:document:open', savePath),
  showDocument: (savePath) => ipcRenderer.invoke('ai:document:show', savePath),
  getSettings: () => ipcRenderer.invoke('ai:settings:get'),
  updateSettings: (settings) => ipcRenderer.invoke('ai:settings:update', settings),
  setApiKey: (provider, apiKey) => ipcRenderer.invoke('ai:key:set', { provider, apiKey }),
  clearApiKey: (provider) => ipcRenderer.invoke('ai:key:clear', provider),
  updateVoiceSettings: (settings) => ipcRenderer.invoke('ai:voice-settings:update', settings),
  setVoiceApiKey: (provider, apiKey) => ipcRenderer.invoke('ai:voice-key:set', { provider, apiKey }),
  clearVoiceApiKey: (provider) => ipcRenderer.invoke('ai:voice-key:clear', provider)
})

contextBridge.exposeInMainWorld('auth', {
  start: () => ipcRenderer.send('auth:start'),
  on: (event, cb) => ipcRenderer.on(event, (_, data) => cb(data))
})

contextBridge.exposeInMainWorld('agent', {
  start: (prompt) => ipcRenderer.invoke('agent:start', { prompt }),
  stop: () => ipcRenderer.send('agent:stop'),
  onStep: (cb) => ipcRenderer.on('agent:step', (_, data) => cb(data)),
  onStatus: (cb) => ipcRenderer.on('agent:status', (_, data) => cb(data))
})

contextBridge.exposeInMainWorld('teachAudio', {
  onFlush: cb => ipcRenderer.on('teach:audio-flush', (_, id) => cb(id)),
  flushed: (id, clips, error) => ipcRenderer.send('teach:audio-ready', { id, clips, error })
})

// Teach Mode controls for the shell recording bar + task run notifications
contextBridge.exposeInMainWorld('teach', {
  getState: () => ipcRenderer.invoke('teach:get-state'),
  finish: () => ipcRenderer.invoke('teach:finish'),
  cancel: () => ipcRenderer.invoke('teach:cancel'),
  onState: (cb) => ipcRenderer.on('teach:state', (_, data) => cb(data))
})

contextBridge.exposeInMainWorld('workflowEvents', {
  onRunStarted: (cb) => ipcRenderer.on('workflow:run-started', (_, data) => cb(data)),
  onRunFinished: (cb) => ipcRenderer.on('workflow:run-finished', (_, data) => cb(data))
})

// Toolbar star (bookmark the active tab) — the list itself lives on the Bookmarks / Home pages
contextBridge.exposeInMainWorld('bookmarks', {
  list: () => ipcRenderer.invoke('bookmarks:list'),
  toggleActive: () => ipcRenderer.invoke('bookmarks:toggle-active'),
  onChanged: (cb) => ipcRenderer.on('bookmarks:changed', (_, items) => cb(items))
})

contextBridge.exposeInMainWorld('electronAPI', {
  transcribeAudio: (payload) => ipcRenderer.invoke('voice:transcribe', payload),
  // Overall download progress for the toolbar ring (same shape as `download:indicator`)
  getDownloadStatus: () => ipcRenderer.invoke('downloads:status'),
  on: (channel, cb) => ipcRenderer.on(channel, (_, data) => cb(data))
})
