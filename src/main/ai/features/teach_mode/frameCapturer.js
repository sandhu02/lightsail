/**
 * Captures downscaled JPEG frames of a tab's page content via webContents.capturePage().
 * Frames are kept in memory only.
 */

const { LIMITS } = require('./teachModeTypes')

class FrameCapturer {
  /** @param {() => (Electron.WebContents|null)} getWebContents */
  constructor(getWebContents) {
    this.getWebContents = getWebContents
    /** @type {{ t: number, reason: string, jpeg: Buffer }[]} */
    this.frames = []
    this.timer = null
    this.inFlight = false
    this.lastCaptureAt = 0
  }

  start() {
    this.stop()
    this.timer = setInterval(() => this.capture('heartbeat'), LIMITS.HEARTBEAT_FRAME_MS)
    this.capture('start')
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /**
   * @param {'heartbeat'|'pre'|'navigation'|'start'|'end'} reason
   */
  async capture(reason) {
    const wc = this.getWebContents()
    if (!wc || wc.isDestroyed()) return
    if (this.inFlight) return
    // Heartbeats yield to recent event-driven captures
    if (reason === 'heartbeat' && Date.now() - this.lastCaptureAt < 1200) return

    this.inFlight = true
    const t = Date.now()
    try {
      const image = await wc.capturePage()
      if (!image || image.isEmpty()) return
      const size = image.getSize()
      const resized = size.width > LIMITS.FRAME_WIDTH ? image.resize({ width: LIMITS.FRAME_WIDTH }) : image
      const jpeg = resized.toJPEG(LIMITS.FRAME_JPEG_QUALITY)
      this.frames.push({ t, reason, jpeg })
      this.lastCaptureAt = t
      this._enforceCap()
    } catch (_) {
      // Page navigating / view hidden — skip this frame
    } finally {
      this.inFlight = false
    }
  }

  _enforceCap() {
    while (this.frames.length > LIMITS.MAX_FRAMES_IN_MEMORY) {
      const idx = this.frames.findIndex(f => f.reason === 'heartbeat')
      this.frames.splice(idx >= 0 ? idx : 0, 1)
    }
  }

  clear() {
    this.frames = []
  }
}

module.exports = { FrameCapturer }
