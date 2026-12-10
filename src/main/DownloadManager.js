const { session, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const { broadcastToInternal } = require('./HistoryManager')

class DownloadManager {
  constructor(win = null) {
    this.win = win
    this.downloads = new Map() // downloadId -> { item, info }
    this.history = [] // completed downloads
    // Bytes of downloads that finished while others were still running, so the toolbar
    // ring keeps counting them and never jumps backwards. Reset when the ring goes idle.
    this.batchDoneBytes = 0

    this.setupDownloadHandling()
    this.loadHistory()
  }

  // Shells (toolbar ring) and internal pages (History → Downloads); never web pages
  _broadcast(channel, data) {
    broadcastToInternal(channel, data)
  }

  setupDownloadHandling() {
    session.defaultSession.on('will-download', (event, item, webContents) => {
      const downloadId = Date.now() + Math.random()
      const downloadInfo = {
        id: downloadId,
        fileName: item.getFilename(),
        url: item.getURL(),
        mimeType: item.getMimeType(),
        totalBytes: item.getTotalBytes(),
        receivedBytes: 0,
        state: 'starting',
        startTime: Date.now(),
        savePath: null
      }

      this.downloads.set(downloadId, { item, info: downloadInfo })

      // Set save path
      const downloadsDir = path.join(require('os').homedir(), 'Downloads')
      const savePath = path.join(downloadsDir, downloadInfo.fileName)
      item.setSavePath(savePath)
      downloadInfo.savePath = savePath

      // Notify renderer
      this._broadcast('download:started', downloadInfo)
      this.updateToolbarIndicator()

      item.on('updated', (event, state) => {
        downloadInfo.receivedBytes = item.getReceivedBytes()
        downloadInfo.totalBytes = item.getTotalBytes()
        downloadInfo.state = state

        if (state === 'progressing') {
          if (item.isPaused()) {
            downloadInfo.state = 'paused'
          } else {
            downloadInfo.state = 'downloading'
          }
        }

        this._broadcast('download:progress', {
          id: downloadId,
          receivedBytes: downloadInfo.receivedBytes,
          totalBytes: downloadInfo.totalBytes,
          state: downloadInfo.state
        })
        this.updateToolbarIndicator()
      })

      item.once('done', (event, state) => {
        downloadInfo.state = state
        downloadInfo.endTime = Date.now()

        this.downloads.delete(downloadId)
        if (state === 'completed') this.batchDoneBytes += item.getReceivedBytes()

        if (state === 'completed') {
          this.addToHistory(downloadInfo)
          this.saveHistory()
        }

        this._broadcast('download:finished', {
          id: downloadId,
          state: state,
          savePath: downloadInfo.savePath
        })

        this.updateToolbarIndicator(state)
        if (this.downloads.size === 0) this.batchDoneBytes = 0
      })
    })
  }

  /**
   * Overall state for the toolbar ring. progress is 0–1 across every running download
   * (plus any that finished in the same batch), or null while some size is unknown.
   */
  getIndicatorState() {
    const active = this.getActiveDownloads()
    let receivedBytes = this.batchDoneBytes
    let totalBytes = this.batchDoneBytes
    let sizeKnown = true
    for (const d of active) {
      receivedBytes += d.receivedBytes || 0
      if (d.totalBytes > 0) totalBytes += d.totalBytes
      else sizeKnown = false
    }
    return {
      active: active.length > 0,
      count: active.length,
      receivedBytes,
      totalBytes,
      progress: active.length > 0 && sizeKnown ? Math.min(1, receivedBytes / totalBytes) : null,
      // An interrupted download is stalled until it resumes: show it like a paused one
      paused: active.length > 0 && active.every(d => d.state === 'paused' || d.state === 'interrupted')
    }
  }

  /** `finished` is the final state of the download that just ended (completed|cancelled|interrupted). */
  updateToolbarIndicator(finished = null) {
    this._broadcast('download:indicator', { ...this.getIndicatorState(), finished })
  }

  addToHistory(downloadInfo) {
    const historyEntry = {
      id: downloadInfo.id,
      file: downloadInfo.fileName,
      url: downloadInfo.url,
      size: this.formatBytes(downloadInfo.totalBytes),
      status: 'Completed',
      timestamp: downloadInfo.endTime,
      savePath: downloadInfo.savePath
    }

    this.history.unshift(historyEntry)
    // Keep only last 100 downloads
    if (this.history.length > 100) {
      this.history = this.history.slice(0, 100)
    }
  }

  getHistory() {
    return this.history
  }

  /** Files written by LightSail AI (Word/Excel exports) — listed like completed downloads. */
  recordGeneratedFile({ fileName, savePath, size }) {
    const id = Date.now() + Math.random()
    this.history.unshift({
      id,
      file: fileName,
      url: '',
      size: this.formatBytes(size || 0),
      status: 'Completed',
      timestamp: Date.now(),
      savePath
    })
    if (this.history.length > 100) this.history = this.history.slice(0, 100)
    this.saveHistory()
    this._broadcast('download:finished', { id, state: 'completed', savePath })
  }

  clearHistory() {
    this.history = []
    this.saveHistory()
  }

  showFileInFolder(filePath) {
    if (fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath)
    }
  }

  pauseDownload(downloadId) {
    const download = this.downloads.get(downloadId)
    if (download && download.item) {
      download.item.pause()
    }
  }

  resumeDownload(downloadId) {
    const download = this.downloads.get(downloadId)
    if (download && download.item) {
      download.item.resume()
    }
  }

  cancelDownload(downloadId) {
    const download = this.downloads.get(downloadId)
    if (download && download.item) {
      download.item.cancel()
    }
  }

  getActiveDownloads() {
    return Array.from(this.downloads.values()).map(({ info }) => info)
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 B'
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
  }

  loadHistory() {
    try {
      const historyPath = path.join(require('os').homedir(), '.lightSail', 'downloads.json')
      if (fs.existsSync(historyPath)) {
        const data = fs.readFileSync(historyPath, 'utf8')
        this.history = JSON.parse(data)
      }
    } catch (error) {
      console.error('Failed to load download history:', error)
      this.history = []
    }
  }

  saveHistory() {
    try {
      const historyDir = path.join(require('os').homedir(), '.lightSail')
      if (!fs.existsSync(historyDir)) {
        fs.mkdirSync(historyDir, { recursive: true })
      }
      const historyPath = path.join(historyDir, 'downloads.json')
      fs.writeFileSync(historyPath, JSON.stringify(this.history, null, 2))
    } catch (error) {
      console.error('Failed to save download history:', error)
    }
  }
}

module.exports = { DownloadManager }