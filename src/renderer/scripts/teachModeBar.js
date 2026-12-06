/**
 * Shell recording bar for Teach Mode: timer, action counter, Done / Cancel.
 * Shown only in the window whose tab is being recorded. Notices (e.g. "Recording discarded")
 * are shown briefly in the same bar, because shell overlays would sit behind the tab view.
 */

(function () {
  const bar = document.getElementById('teach-bar')
  if (!bar || !window.teach) return

  const timeEl = document.getElementById('teach-bar-time')
  const countEl = document.getElementById('teach-bar-count')
  const noticeEl = document.getElementById('teach-bar-notice')
  const labelEl = bar.querySelector('.teach-bar-label')
  const actionsEl = document.getElementById('teach-bar-actions')
  const confirmEl = document.getElementById('teach-bar-confirm')
  const doneBtn = document.getElementById('teach-bar-done')
  const cancelBtn = document.getElementById('teach-bar-cancel')

  let startedAt = null
  let tick = null
  let noticeTimer = null
  let recording = false

  function layoutChanged() {
    window.dispatchEvent(new Event('lightsail:layout-changed'))
  }

  function setVisible(visible) {
    if (bar.hidden === !visible) return
    bar.hidden = !visible
    layoutChanged()
  }

  function formatElapsed() {
    if (!startedAt) return '00:00'
    const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  }

  function showConfirm(show) {
    confirmEl.hidden = !show
    actionsEl.hidden = show
  }

  function showNotice(text) {
    clearTimeout(noticeTimer)
    bar.classList.add('is-notice')
    labelEl.textContent = 'Teach Mode'
    timeEl.hidden = true
    countEl.hidden = true
    bar.querySelector('.teach-bar-sep').hidden = true
    actionsEl.hidden = true
    confirmEl.hidden = true
    noticeEl.textContent = text
    setVisible(true)
    noticeTimer = setTimeout(() => { if (!recording) setVisible(false) }, 3500)
  }

  function render(state) {
    recording = Boolean(state && state.state === 'recording' && state.inThisWindow)

    if (recording) {
      clearTimeout(noticeTimer)
      bar.classList.remove('is-notice')
      labelEl.textContent = 'Recording'
      timeEl.hidden = false
      countEl.hidden = false
      bar.querySelector('.teach-bar-sep').hidden = false
      if (!tick) noticeEl.textContent = 'Show or describe your task, then press Done'
      if (confirmEl.hidden) actionsEl.hidden = false
      startedAt = state.startedAt
      const n = state.actionCount || 0
      countEl.textContent = `${n} action${n === 1 ? '' : 's'}`
      timeEl.textContent = formatElapsed()
      if (!tick) tick = setInterval(() => { timeEl.textContent = formatElapsed() }, 1000)
      doneBtn.disabled = false
      setVisible(true)
    } else {
      clearInterval(tick)
      tick = null
      startedAt = null
      showConfirm(false)
      if (state && state.notice) {
        showNotice(state.notice)
      } else if (!bar.classList.contains('is-notice')) {
        setVisible(false)
      }
    }
  }

  doneBtn.addEventListener('click', async () => {
    doneBtn.disabled = true
    const res = await window.teach.finish()
    if (res && res.ok === false && res.error) showNotice(res.error)
  })

  cancelBtn.addEventListener('click', () => showConfirm(true))
  document.getElementById('teach-bar-confirm-no').addEventListener('click', () => showConfirm(false))
  document.getElementById('teach-bar-confirm-yes').addEventListener('click', async () => {
    showConfirm(false)
    await window.teach.cancel()
  })

  window.teach.onState(render)
  window.teach.getState().then(render).catch(() => {})
})()
