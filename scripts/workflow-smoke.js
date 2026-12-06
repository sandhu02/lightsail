// Run with node scripts/workflow-smoke.js. Uses an isolated Electron profile and local fixtures.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lightsail-workflow-test-'))
  try {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const result = require('node:child_process').spawnSync(require('electron'), [__filename, profile], {
      env, windowsHide: true, stdio: 'inherit', timeout: 90000
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('lightsail-workflow-test-')) {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }
} else {
  const { app } = require('electron')
  app.setPath('userData', process.argv[2])
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
  app.whenReady().then(run).then(() => app.exit(0), err => { console.error(err); app.exit(1) })
}

async function until(test, description) {
  for (let i = 0; i < 150; i++) {
    if (await test()) return
    await sleep(40)
  }
  throw Error('Timed out waiting for ' + description)
}

async function run() {
  const { BrowserWindow, session } = require('electron')
  const { unzipSync, strFromU8 } = require('fflate')
  const { once } = require('node:events')
  const server = require('node:http').createServer(async (req, res) => {
    res.setHeader('Content-Type', 'text/html')
    if (req.url === '/slow') await sleep(700)
    if (req.url === '/research') return res.end('<title>Source</title><article>The tender closes Friday.</article>')
    res.end('<title>Inbox</title><main>Assignment request from teacher</main>' +
      '<form onsubmit="event.preventDefault();document.querySelector(\'small\').textContent=\'Results for \'+this.q.value"><input name="q" placeholder="Search mail"></form><small></small>' +
      '<a target="_blank" href="/research">Research</a>' +
      '<button onclick="document.querySelector(\'input[type=file]\').click()">Attach report</button>' +
      '<input type="file" hidden onchange="document.querySelector(\'output\').textContent=this.files[0].name"><output></output>' +
      '<button onclick="if(document.querySelector(\'output\').textContent) this.textContent=\'Sent to teacher (fixture)\'">Send to teacher</button>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  session.defaultSession.webRequest.onBeforeRequest((req, cb) => {
    cb({ cancel: /^https?:/.test(req.url) && !req.url.startsWith(origin + '/') })
  })

  const { AISecretsStore } = require('../src/main/ai/settings/aiSecretsStore')
  AISecretsStore.prototype.getVoiceApiKey = async () => 'fixture'
  AISecretsStore.prototype.getApiKey = async () => 'fixture'
  const TabManager = require('../src/main/TabsManager')
  const { registerIpcHandlers } = require('../src/main/ipcHandlers')
  const { AutoNavService } = require('../src/main/ai/features/auto_nav/autoNavService')
  const { buildDOMSnapshot } = require('../src/main/ai/features/auto_nav/domSnapshotBuilder')
  const { attachDocument, createDocument } = require('../src/main/ai/features/auto_nav/researchDocument')
  const { prepareRun } = require('../src/main/ai/features/teach_mode/workflowRunner')

  const win = new BrowserWindow({ show: false, width: 1080, height: 720, webPreferences: {
    offscreen: true, backgroundThrottling: false, preload: path.resolve(__dirname, '../src/preload/preload.js')
  } })
  const tabs = new TabManager(win)
  registerIpcHandlers(tabs, { getHistory: () => [], getActiveDownloads: () => [] }, { bookmarks: { list: () => [] } })
  await win.loadFile(path.resolve(__dirname, '../src/renderer/index.html'))
  const shell = script => win.webContents.executeJavaScript(script, true)
  const homeId = tabs.createTab()
  const home = tabs.getActiveWebContents()
  await until(() => !home.isLoading(), 'home')
  const motion = []
  const originalLayout = tabs.updateLayout.bind(tabs)
  tabs.updateLayout = layout => { motion.push(layout.rightInset); originalLayout(layout) }
  await shell("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
  await shell("document.querySelector('#ask-ai').click()")
  await until(() => tabs.rightInset === 360, 'panel open')
  await shell("document.querySelector('#ask-ai-close').click()")
  await until(() => tabs.rightInset === 0, 'panel closed')
  if (!await shell("matchMedia('(prefers-reduced-motion: reduce)').matches")) assert(motion.some(n => n > 0 && n < 360), 'Observed insets ' + motion.join(', '))
  const inboxId = tabs.createTab(origin + '/slow')
  const inbox = tabs.getActiveWebContents()
  const loading = () => shell("document.querySelector('#reload').getAttribute('aria-busy')")
  await until(async () => await loading() === 'true', 'loading indicator')
  tabs.switchTab(homeId)
  await until(async () => await loading() === 'false', 'background loading isolation')
  tabs.switchTab(inboxId)
  await until(async () => await loading() === 'false', 'load completion')
  await shell("document.querySelector('#reload').click()")
  await until(async () => await loading() === 'true', 'reload started')
  await until(async () => await loading() === 'false', 'reload stopped')
  console.log('PASS native panel motion and active-tab reload state')

  let analysisParts
  global.fetch = async (url, init) => {
    assert(String(url).includes('generativelanguage.googleapis.com'))
    analysisParts = JSON.parse(init.body).contents[0].parts
    const plan = { valid: true, startUrl: origin, name: 'Prepare tender report', parameters: [],
      steps: [{ action: 'task', description: 'Find relevant mail, research the tender, then attach the report.' }] }
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan) }] } }] })
  }
  await shell("window.fixtureTracks = []; window.fixtureTone = async () => { const ctx = new AudioContext(); await ctx.resume(); const o = ctx.createOscillator(); const dest = ctx.createMediaStreamDestination(); o.connect(dest); o.start(); fixtureTracks.push(...dest.stream.getTracks()); return dest.stream }; navigator.mediaDevices.getUserMedia = window.fixtureTone; navigator.mediaDevices.getDisplayMedia = window.fixtureTone; void 0")
  tabs.switchTab(homeId)
  assert((await home.executeJavaScript('window.teach.start()')).ok)
  await until(async () => await shell("!document.querySelector('#teach-bar').hidden"), 'teach bar')
  const sources = process.platform === 'win32' ? ['mic', 'device'] : ['mic']
  for (const source of sources) {
    await shell("document.querySelector('#teach-" + source + "').click()")
    await until(async () => await shell("document.querySelector('#teach-" + source + "').getAttribute('aria-pressed') === 'true'"), source)
  }
  await sleep(1250)
  if (sources.length > 1) await shell("document.querySelector('#teach-mic').click()")
  assert((await home.executeJavaScript('window.teach.finish()')).ok)
  await until(() => analysisParts, 'audio-only Gemini request')
  const clips = analysisParts.filter(p => p.inlineData?.mimeType === 'audio/webm')
  assert.equal(clips.length, sources.length)
  clips.forEach(p => assert(Buffer.from(p.inlineData.data, 'base64').length > 50))
  assert(await shell("fixtureTracks.every(track => track.readyState === 'ended')"))
  await until(async () => (await home.executeJavaScript('window.teach.getDraft()'))?.phase === 'ready', 'workflow draft')
  const draft = await home.executeJavaScript('window.teach.getDraft()')
  assert(prepareRun(draft.workflow, {}).maxSteps >= 150)
  const saved = await home.executeJavaScript('window.teach.saveDraft(' + JSON.stringify({ draftId: draft.draftId, name: draft.workflow.name }) + ')')
  assert.equal(saved.workflow.steps[0].action, 'task')
  console.log('PASS independent synthetic audio, final flush, narration-only analysis and saved task')

  // A second recording follows active tabs, then cancel must release both media and raw data.
  tabs.switchTab(homeId)
  assert((await home.executeJavaScript('window.teach.start()')).ok)
  await until(async () => await shell("!document.querySelector('#teach-bar').hidden"), 'second recording')
  await shell("document.querySelector('#teach-mic').click()")
  await until(async () => await shell("document.querySelector('#teach-mic').getAttribute('aria-pressed') === 'true'"), 'microphone restart')
  tabs.switchTab(inboxId)
  assert.equal((await home.executeJavaScript('window.teach.getState()')).isThisTab, false)
  assert((await shell('window.teach.cancel()')).ok)
  await until(async () => await shell("fixtureTracks.every(track => track.readyState === 'ended')"), 'cancel cleanup')

  await inbox.executeJavaScript("window.keyLog = []; for (const t of ['focusin','keydown','keypress','keyup','submit']) document.addEventListener(t, e => keyLog.push([t, e.key, e.target.tagName]), true); void 0")
  let step = 0
  global.fetch = async (url, init) => {
    assert(String(url).includes('api.openai.com'))
    const { messages } = JSON.parse(init.body)
    const observation = messages.at(-1).content
    const prior = messages.filter(m => m.role === 'tool').at(-1)
    if (prior) assert.equal(JSON.parse(prior.content).success, true, prior.content)
    assert(messages.length <= 12)
    const indexOf = label => Number(observation.split('\n').find(l => l.startsWith('[') && l.includes(label))?.match(/^\[(\d+)\]/)?.[1])
    step++
    let name = 'read_text', args = {}
    if (step === 1) { name = 'type_text'; args = { index: indexOf('Search mail'), text: 'assignments', pressEnter: true } }
    if (step === 2) {
      assert(observation.includes('Results for assignments'), observation + '\n' + JSON.stringify(await inbox.executeJavaScript('keyLog')))
      name = 'click'; args = { index: indexOf('Research') }
    }
    if (step === 3) assert(observation.includes('The tender closes Friday.'))
    if (step === 4) {
      assert(JSON.parse(prior.content).data.text.includes('Friday'))
      name = 'save_note'; args = { key: 'Deadline', text: 'Friday. Source: ' + origin + '/research' }
    }
    if (step === 32) {
      assert(observation.includes('Deadline: Friday.'))
      name = 'switch_tab'; args = { id: inboxId }
    }
    if (step === 33) { name = 'create_document'; args = { title: 'Tender report', body: '# Deadline\nFriday & confirmed' } }
    if (step === 34) { name = 'attach_document'; args = { index: indexOf('Attach report') } }
    if (step === 35) {
      assert(observation.includes('Tender report.docx'))
      name = 'click'; args = { index: indexOf('Send to teacher') }
    }
    if (step === 36) {
      assert(observation.includes('Sent to teacher (fixture)'))
      name = 'done'; args = { success: true, summary: 'Verified delivery in the local fixture.' }
    }
    return Response.json({ choices: [{ message: { tool_calls: [{ id: 't' + step, function: { name, arguments: JSON.stringify(args) } }] } }] })
  }
  const service = new AutoNavService(tabs, { getExecutionSettings: async () => ({ provider: 'openai', apiKey: 'fixture' }) }, win)
  const result = await service.start('Research the tender and attach a formatted Word file')
  assert.equal(result.goalReached, true, result.error || result.summary)
  assert.equal(result.totalSteps, 36)
  const bytes = await inbox.executeJavaScript("document.querySelector('input[type=file]').files[0].arrayBuffer()")
  assert(strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']).includes('Friday &amp; confirmed'))
  const { elements } = await buildDOMSnapshot(inbox)
  await attachDocument(inbox, elements.find(el => el.type === 'file').index, createDocument('Second', 'Direct input'))
  assert.equal(await inbox.executeJavaScript("document.querySelector('output').textContent"), 'Second.docx')
  console.log('PASS 36-step mail search, research, Word attachment and simulated send')

  let enteredProvider = false
  global.fetch = (_, { signal }) => new Promise((resolve, reject) => {
    enteredProvider = true
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const pending = service.start('Read the page')
  await until(() => enteredProvider, 'pending provider')
  service.stop()
  assert.equal((await pending).status, 'stopped')
  console.log('PASS cancellation during provider request')

  let replayCalls = 0
  global.fetch = async (url, init) => {
    assert(String(url).includes('api.openai.com'))
    const { messages } = JSON.parse(init.body)
    assert(messages[1].content.includes(saved.workflow.steps[0].description))
    const observation = messages.at(-1).content
    const index = Number(observation.split('\n').find(l => l.startsWith('[') && l.includes('Attach report'))?.match(/^\[(\d+)\]/)?.[1])
    const actions = [
      ['create_document', { title: 'Replay', body: '# Findings\nResearch in this run' }],
      ['attach_document', { index }],
      ['done', { success: true, summary: 'Attached Replay.docx' }]
    ]
    if (replayCalls === 2) assert(observation.includes('Replay.docx'))
    const [name, args] = actions[replayCalls++]
    return Response.json({ choices: [{ message: { tool_calls: [{ id: 'replay' + replayCalls, function: { name, arguments: JSON.stringify(args) } }] } }] })
  }
  const launch = await home.executeJavaScript('window.workflows.run(' + JSON.stringify(saved.workflow.id) + ', {})')
  assert(launch.ok, launch.error)
  await until(async () => {
    const { workflow } = await home.executeJavaScript('window.workflows.get(' + JSON.stringify(saved.workflow.id) + ')')
    if (workflow.stats.lastRunStatus === 'error') throw Error('Replay failed')
    return workflow.stats.lastRunStatus === 'completed'
  }, 'saved workflow replay')
  assert.equal(replayCalls, 3)
  console.log('PASS saved-task IPC replay and persisted completion')
  server.close()
  win.destroy()
}
