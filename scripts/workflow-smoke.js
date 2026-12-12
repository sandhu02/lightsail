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
  app.setPath('downloads', require('path').join(process.argv[2], 'Downloads')) // generated files stay in the temp profile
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
    if (req.url === '/article') {
      return res.end('<title>Battery recycling explained</title><meta name="description" content="How recyclers recover lithium from old EV packs.">' +
        '<nav>Home News Sports Weather</nav><article><h1>Battery recycling explained</h1>' +
        '<p>Hydrometallurgical recycling dissolves black mass in acid and recovers up to 95 percent of the cobalt and nickel.</p>' +
        '<p>The EU battery regulation requires 50 percent lithium recovery by 2027 and 80 percent by 2031.</p>' +
        '<p>Pyrometallurgy smelts whole cells, which is simpler but loses most of the lithium in the slag.</p></article>')
    }
    if (req.url === '/courses') {
      // Clickable only through page script: a delegated tbody listener (no cursor, role or tabindex),
      // a :hover cursor rule and a React-style onClick prop.
      return res.end('<title>Courses</title><style>.quiz:hover{cursor:pointer}</style><p>Select a row to open that course workspace.</p>' +
        '<table><thead><tr><th>Course no</th><th>Course name</th></tr></thead><tbody id="courses">' +
        '<tr data-code="HUM430"><td>HUM430</td><td>French</td></tr><tr data-code="CSC334"><td>CSC334</td><td>Parallel and Distributed Computing</td></tr></tbody></table>' +
        '<div class="quiz">Quiz 3</div><div id="react">Open resources</div><output id="opened"></output><script>' +
        'const show = t => document.querySelector("#opened").textContent = t;' +
        'document.querySelector("#courses").addEventListener("click", e => { const row = e.target.closest("tr"); if (row && e.isTrusted) show("Opened " + row.dataset.code) });' +
        'document.querySelector(".quiz").addEventListener("click", () => show("Quiz"));' +
        'document.querySelector("#react")["__reactProps$fixture"] = { onClick() {} };</script>')
    }
    if (req.url === '/captcha-login') {
      // reCAPTCHA-shaped widget: the anchor iframe (blocked offline, but laid out) + the token field it fills
      return res.end('<title>Student Console</title><form id="f"><input name="reg" placeholder="Registration number">' +
        '<div class="g-recaptcha"><div><iframe title="reCAPTCHA" style="width:304px;height:78px;border:0" ' +
        'src="https://www.google.com/recaptcha/api2/anchor?k=fixture&size=normal"></iframe></div>' +
        '<textarea id="g-recaptcha-response" name="g-recaptcha-response" style="display:none"></textarea></div>' +
        '<button>Sign in</button><p id="msg"></p></form><script>document.querySelector("#f").onsubmit = e => { e.preventDefault();' +
        'if (!document.querySelector("textarea").value) return void (msg.textContent = "Tick the I\'m not a robot box first.");' +
        'location.href = "/quizzes" }</script>')
    }
    if (req.url === '/quizzes') {
      // An invisible reCAPTCHA badge must not pause the run
      return res.end('<title>Quizzes</title><main>French quiz 3 is due Friday.</main><div class="grecaptcha-badge">' +
        '<iframe style="width:256px;height:60px;border:0" src="https://www.google.com/recaptcha/api2/anchor?k=fixture&size=invisible"></iframe></div>')
    }
    if (req.url === '/portal') {
      // A sign-in form with a reCAPTCHA, both under a "What's new" popup whose close control is an icon-only button
      return res.end('<title>Student Portal</title><form id="f"><input name="roll" placeholder="Roll number"><input id="pw" type="password" placeholder="Password">' +
        '<div class="g-recaptcha"><iframe title="reCAPTCHA" style="width:304px;height:78px;border:0" src="https://www.google.com/recaptcha/api2/anchor?k=fixture&size=normal"></iframe>' +
        '<textarea name="g-recaptcha-response" style="display:none"></textarea></div><button>Sign in</button><p id="msg"></p></form>' +
        '<div id="news" style="position:fixed;inset:0;background:rgba(10,20,60,.92);display:grid;place-items:center"><section style="width:70%;padding:20px;background:#123;color:#fff">' +
        '<h2>What\'s new</h2><p>Final notices: deadline 10 December</p><button class="close-btn" onclick="news.remove()"><svg width="18" height="18"></svg></button></section></div>' +
        '<script>f.onsubmit = e => { e.preventDefault(); if (pw.value === "hunter2" && document.querySelector("textarea").value) location.href = "/quizzes";' +
        'else msg.textContent = "Wrong password or CAPTCHA" }</script>')
    }
    if (req.url === '/login') {
      // A plain sign-in form: only the right roll number and password open the quizzes
      return res.end('<title>Portal Login</title><form id="f"><input name="roll" placeholder="Roll number"><input id="pw" type="password" placeholder="Password">' +
        '<button>Sign in</button><p id="msg"></p></form><script>f.onsubmit = e => { e.preventDefault();' +
        'if (f.roll.value === "SP23-BCS-048" && pw.value === "s3cret-pw!") location.href = "/quizzes"; else msg.textContent = "Wrong roll number or password" }</script>')
    }
    if (req.url === '/members') return res.end('<title>Members</title><main><p>' + 'Private account page text. '.repeat(20) + '</p><input type="password"></main>')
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
  const otherOrigin = 'http://localhost:' + server.address().port // same server, another site for the browser
  session.defaultSession.webRequest.onBeforeRequest((req, cb) => {
    cb({ cancel: /^https?:/.test(req.url) && !req.url.startsWith(origin + '/') && !req.url.startsWith(otherOrigin + '/') })
  })

  const { AISecretsStore } = require('../src/main/ai/settings/aiSecretsStore')
  AISecretsStore.prototype.getVoiceApiKey = async () => 'fixture'
  AISecretsStore.prototype.getApiKey = async () => 'fixture'
  // In-memory stand-in for the OS keychain: saved task passwords never touch the real one
  const keytar = require('keytar')
  const keychain = new Map()
  Object.assign(keytar, {
    setPassword: async (service, account, password) => { keychain.set(service + '|' + account, password) },
    getPassword: async (service, account) => keychain.get(service + '|' + account) ?? null,
    deletePassword: async (service, account) => keychain.delete(service + '|' + account),
    findCredentials: async service => [...keychain].filter(([key]) => key.startsWith(service + '|'))
      .map(([key, password]) => ({ account: key.slice(service.length + 1), password }))
  })
  const TabManager = require('../src/main/TabsManager')
  const { registerIpcHandlers } = require('../src/main/ipcHandlers')
  const { AutoNavService } = require('../src/main/ai/features/auto_nav/autoNavService')
  const { buildDOMSnapshot, snapshotToText } = require('../src/main/ai/features/auto_nav/domSnapshotBuilder')
  const { ActionExecutor } = require('../src/main/ai/features/auto_nav/actionExecutor')
  const { attachDocument, createDocument } = require('../src/main/ai/features/auto_nav/researchDocument')
  const { prepareRun } = require('../src/main/ai/features/teach_mode/workflowRunner')

  const win = new BrowserWindow({ show: false, width: 1080, height: 720, webPreferences: {
    offscreen: true, backgroundThrottling: false, preload: path.resolve(__dirname, '../src/preload/preload.js')
  } })
  const tabs = new TabManager(win)
  registerIpcHandlers(tabs, { getHistory: () => [], getActiveDownloads: () => [], getIndicatorState: () => ({ active: false }) }, { bookmarks: { list: () => [] } })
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
  const transcribed = []
  global.fetch = async (url, init) => {
    if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') {
      assert.equal(init.body.get('model'), 'gpt-transcribe')
      transcribed.push(init.body.get('file').size)
      return Response.json({ text: 'Every time, open the newest unread tender email.' })
    }
    assert.equal(String(url), 'https://api.openai.com/v1/responses')
    const body = JSON.parse(init.body)
    assert.equal(body.model, 'gpt-6-luna')
    assert.equal(body.text.format.type, 'json_schema')
    assert.equal(body.text.format.schema.properties.steps.type, 'array')
    analysisParts = body.input[0].content
    const plan = { valid: true, startUrl: origin, name: 'Prepare tender report', parameters: [],
      guidelines: ['Always use the newest unread tender email.'],
      steps: [{ action: 'task', description: 'Find relevant mail, research the tender, then attach the report.' },
        { action: 'click', dynamic: true, description: 'Open the newest unread tender email.', selectionRule: 'Newest unread email mentioning a tender',
          exampleValue: 'Tender Notification - Drone Software', targetText: 'Tender Notification - Drone Software', output: 'tender topic' }] }
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] })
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
  await until(() => analysisParts, 'audio-only OpenAI request')
  assert.equal(transcribed.length, sources.length)
  transcribed.forEach(size => assert(size > 50))
  assert.equal(analysisParts.filter(p => p.type === 'input_text' && p.text.includes('newest unread tender email')).length, sources.length)
  assert(await shell("fixtureTracks.every(track => track.readyState === 'ended')"))
  await until(async () => (await home.executeJavaScript('window.teach.getDraft()'))?.phase === 'ready', 'workflow draft')
  const draft = await home.executeJavaScript('window.teach.getDraft()')
  assert(prepareRun(draft.workflow, {}).maxSteps >= 150)
  const saved = await home.executeJavaScript('window.teach.saveDraft(' + JSON.stringify({ draftId: draft.draftId, name: draft.workflow.name }) + ')')
  assert.equal(saved.workflow.steps[0].action, 'task')
  const picked = saved.workflow.steps[1]
  assert(picked.dynamic && !picked.target && picked.example.includes('Drone'), JSON.stringify(picked))
  const replay = prepareRun(saved.workflow, {}).goalPrompt
  assert(replay.includes('Always use the newest unread tender email.') && replay.includes('Decide on this run: Newest unread email mentioning a tender'), replay)
  assert(!replay.includes('element text:'), replay)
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
    assert.equal(String(url), 'https://api.openai.com/v1/responses')
    const { input: messages, tools, model } = JSON.parse(init.body)
    assert(tools.every(t => t.type === 'function' && t.name && t.parameters) && model === 'gpt-6-luna')
    const observation = messages.at(-1).content
    const prior = messages.filter(m => m.type === 'function_call_output').at(-1)
    if (prior) {
      assert(messages.some(m => m.type === 'function_call' && m.call_id === prior.call_id))
      prior.content = prior.output
      assert.equal(JSON.parse(prior.content).success, true, prior.content)
    }
    assert(messages.length <= 12)
    const indexOf = label => Number(observation.split('\n').find(l => l.startsWith('[') && l.includes(label))?.match(/^\[(\d+)\]/)?.[1])
    step++
    let name = 'read_text', args = {}
    if (step === 1) {
      assert(tools.some(t => t.name === 'wait_for_captcha'), 'Auto Navigate runs offer wait_for_captcha')
      name = 'type_text'; args = { index: indexOf('Search mail'), text: 'assignments', pressEnter: true }
    }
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
    return Response.json({ output: [{ type: 'reasoning', summary: [] }, { type: 'function_call', call_id: 't' + step, name, arguments: JSON.stringify(args) }] })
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

  // done right after create_spreadsheet: with no destination named, the workbook is saved to Downloads and
  // the run completes; with Google Sheets named, the model is sent back (twice at most) with Sheets steps.
  const scriptedRun = async (goal, actions) => {
    const outputs = []
    let call = 0
    global.fetch = async (url, init) => {
      const prior = JSON.parse(init.body).input.filter(m => m.type === 'function_call_output').at(-1)
      if (prior) outputs.push(JSON.parse(prior.output))
      const [name, args] = actions[call++]
      return Response.json({ output: [{ type: 'function_call', call_id: 'file' + call, name, arguments: JSON.stringify(args) }] })
    }
    return { result: await service.start(goal), outputs, calls: () => call }
  }
  const table = '| Theme | Price |\n|---|---|\n| Prestige | $350 |\n| Impulse | $380 |'
  const plain = await scriptedRun('Find Shopify themes for a watch brand and make an Excel sheet of them', [
    ['create_spreadsheet', { title: 'Watch Brand Themes', table }],
    ['done', { success: true, summary: 'Listed two themes.' }]
  ])
  assert.equal(plain.calls(), 2)
  assert.equal(plain.result.goalReached, true, plain.result.error || plain.result.summary)
  assert.equal(plain.result.summary, 'Listed two themes. Saved Watch Brand Themes.xlsx to Downloads.')
  assert.deepEqual(plain.result.files.map(f => f.fileName), ['Watch Brand Themes.xlsx'])
  assert(strFromU8(unzipSync(fs.readFileSync(plain.result.files[0].savePath))['xl/worksheets/sheet1.xml']).includes('Prestige'))

  const sheets = await scriptedRun('Put Shopify watch themes into Google Sheets', [
    ['create_spreadsheet', { title: 'Sheets Themes', table }],
    ['done', { success: true, summary: 'Done.' }],
    ['done', { success: true, summary: 'Done.' }],
    ['done', { success: true, summary: 'Could not open Google Sheets offline.' }]
  ])
  assert.equal(sheets.calls(), 4)
  const reminder = sheets.outputs[1]
  assert(reminder.rejected && reminder.message.includes('docs.google.com/spreadsheets/create') && !reminder.message.includes('document/create'), JSON.stringify(reminder))
  assert(sheets.outputs[2].rejected, 'A second premature done is sent back too')
  assert.equal(sheets.result.goalReached, true)
  assert.deepEqual(sheets.result.files.map(f => f.fileName), ['Sheets Themes.xlsx'])
  // The reminder is shown as the agent reconsidering, not as a failed step
  await until(async () => await shell("[...document.querySelectorAll('.agent-step[id$=\"-step-2\"]')].at(-1)?.dataset.status") === 'thinking', 'step 2 shown as a reminder')
  assert(!(await shell("[...document.querySelectorAll('.agent-step[id$=\"-step-2\"]')].at(-1).textContent")).includes('Google Docs'))
  console.log('PASS prepared spreadsheet: saved when no site is named, Sheets-specific reminder otherwise')

  let replayCalls = 0
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses')
    const { input: messages, model } = JSON.parse(init.body)
    assert.equal(model, 'gpt-6-luna')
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
    return Response.json({ output: [{ type: 'function_call', call_id: 'replay' + replayCalls, name, arguments: JSON.stringify(args) }] })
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

  tabs.createTab(origin + '/courses')
  const courses = tabs.getActiveWebContents()
  await until(() => !courses.isLoading(), 'courses page')
  const coursesSnapshot = await buildDOMSnapshot(courses)
  assert(!courses.debugger.isAttached(), 'The snapshot detaches the DevTools protocol')
  const listed = coursesSnapshot.elements.filter(el => el.clickable)
  assert.deepEqual(listed.map(el => el.tag + ' ' + el.text),
    ['tr HUM430 French', 'tr CSC334 Parallel and Distributed Computing', 'div Quiz 3', 'div Open resources'], JSON.stringify(coursesSnapshot.elements))
  assert(snapshotToText(coursesSnapshot).includes('<tr> clickable "HUM430 French"'))
  // A hidden test window receives no OS input, so record the mouse events and check where they land.
  const input = []
  courses.sendInputEvent = event => input.push(event)
  const clicked = await new ActionExecutor(courses).execute('click', { index: listed[0].index })
  assert(clicked.success && clicked.message.includes('HUM430'), clicked.message)
  assert.deepEqual(input.map(e => e.type), ['mouseMove', 'mouseDown', 'mouseUp'])
  const { x, y } = input[1]
  assert.equal(await courses.executeJavaScript(`document.elementFromPoint(${x}, ${y}).closest('tr').dataset.code`), 'HUM430')
  delete courses.sendInputEvent
  console.log('PASS script-clickable table rows are listed and clicked with real mouse input')

  // Saved tasks pause on a CAPTCHA with an in-page prompt and resume once the user has solved it
  const { CAPTCHA_WORLD_ID } = require('../src/main/ai/features/auto_nav/captchaGate')
  let task = null
  const promptShown = async () => !task.isDestroyed() && await task.executeJavaScript('Boolean(document.querySelector("[data-lightsail-captcha]"))')
  const pressOnPrompt = button => task.executeJavaScriptInIsolatedWorld(CAPTCHA_WORLD_ID, [{ code: `window.__lightSailCaptcha.shadow.querySelector('.${button}').click()` }])
  const badge = () => shell("document.querySelector('#agent-status-badge').textContent")
  let captchaCalls = 0
  global.fetch = async (url, init) => {
    const { input: messages, tools } = JSON.parse(init.body)
    const observation = messages.at(-1).content
    const prior = messages.filter(m => m.type === 'function_call_output').at(-1)
    const indexOf = label => Number(observation.split('\n').find(l => l.startsWith('[') && l.includes(label))?.match(/^\[(\d+)\]/)?.[1])
    assert(!observation.includes('Stop task'), 'The prompt is gone before the page is observed')
    let name = 'click', args = { index: indexOf('Sign in') }
    captchaCalls++
    if (captchaCalls === 1) {
      assert(tools.some(t => t.name === 'wait_for_captcha'))
      assert(observation.includes('Human verification: the user worked on the reCAPTCHA and pressed Continue'), observation)
    }
    if (captchaCalls === 2) {
      assert(observation.includes("Tick the I'm not a robot box first."), observation)
      name = 'done'; args = { success: false, summary: 'Sign-in is blocked: the portal requires completing its reCAPTCHA.' }
    }
    if (captchaCalls === 3) {
      const output = JSON.parse(prior.output)
      assert(output.rejected && output.message.includes('solved the reCAPTCHA'), prior.output)
      assert(observation.includes('reCAPTCHA on this page is solved by the user'), observation)
    }
    if (captchaCalls === 4) {
      assert(observation.includes('French quiz 3') && !observation.includes('Human verification'), observation)
      name = 'done'; args = { success: true, summary: 'French quiz 3 is due Friday.' }
    }
    return Response.json({ output: [{ type: 'function_call', call_id: 'captcha' + captchaCalls, name, arguments: JSON.stringify(args) }] })
  }
  const captchaService = new AutoNavService(tabs, { getTeachExecutionSettings: async () => ({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'fixture' }) }, win)
  const captchaRun = captchaService.startWorkflow({
    id: 'captcha', name: 'Check French Quizzes', startUrl: origin + '/captcha-login', parameters: [], guidelines: [],
    steps: [{ action: 'task', description: 'Sign in and open the French quizzes' }]
  }, {}, { onStarted: ({ tabId }) => { task = tabs.tabs.get(tabId).view.webContents } })
  // 1. Paused before the model is asked anything; Continue resumes without solving
  await until(async () => task && await promptShown(), 'CAPTCHA prompt on the login page')
  assert.equal(captchaCalls, 0)
  assert.equal(await badge(), 'Waiting')
  await pressOnPrompt('continue')
  // 2. Giving up because of the CAPTCHA re-opens the prompt; solving it resumes the run by itself
  await until(async () => captchaCalls === 2 && await promptShown(), 'prompt after done(false) blamed the CAPTCHA')
  assert.equal(await badge(), 'Waiting')
  await task.executeJavaScript("document.querySelector('textarea').value = 'fixture-token'")
  const captchaResult = await captchaRun
  assert.equal(captchaResult.goalReached, true, captchaResult.error || captchaResult.summary)
  assert.equal(captchaResult.totalSteps, 4)
  assert(!await promptShown(), 'The prompt is removed when the run ends')
  assert.equal(await shell("document.querySelector('[id$=\"-captcha-1\"]').dataset.status"), 'done')
  console.log('PASS saved task waits for the user to solve a CAPTCHA, with an in-page prompt')

  // Auto Navigate on a sign-in page under a popup: the agent is told to close the popup first (no pause
  // while the CAPTCHA is hidden), then one pause covers the CAPTCHA and the password, which the user
  // types into the page. The password never reaches the AI; trying to type one pauses again.
  tabs.createTab(origin + '/portal')
  const portal = tabs.getActiveWebContents()
  await until(() => !portal.isLoading(), 'portal page')
  const inPrompt = code => portal.executeJavaScriptInIsolatedWorld(CAPTCHA_WORLD_ID, [{ code: `(s => s ? ${code} : null)(window.__lightSailCaptcha && window.__lightSailCaptcha.shadow)` }])
  const portalPrompt = () => inPrompt('s.querySelector(".title").textContent + " | " + s.querySelector(".message").textContent')
  const continuePortal = () => inPrompt('s.querySelector(".continue").click()')
  const bodies = []
  let portalCalls = 0
  const scriptPortal = steps => {
    portalCalls = 0
    global.fetch = async (url, init) => {
      bodies.push(init.body)
      const { input: messages } = JSON.parse(init.body)
      const observation = messages.at(-1).content
      const prior = messages.filter(m => m.type === 'function_call_output').at(-1)
      const indexOf = label => Number(observation.split('\n').find(l => l.startsWith('[') && l.includes(label))?.match(/^\[(\d+)\]/)?.[1])
      const [name, args] = await steps[portalCalls++]({ observation, prior: prior && JSON.parse(prior.output), indexOf })
      return Response.json({ output: [{ type: 'function_call', call_id: 'portal' + portalCalls, name, arguments: JSON.stringify(args) }] })
    }
  }
  scriptPortal([
    async ({ observation, indexOf }) => {
      assert.equal(await portalPrompt(), null, 'No pause while the CAPTCHA is hidden under the popup')
      assert(observation.includes('POPUP OPEN: "What\'s new') && observation.includes('reCAPTCHA on this page is hidden behind a popup'), observation)
      assert(/<input> type="password" placeholder="Password" \(password: the user enters it\) \(behind popup\)/.test(observation), observation)
      return ['click', { index: indexOf('Close popup') }]
    },
    async ({ observation, indexOf }) => {
      assert(observation.includes('value="(filled by the user)"') && observation.includes('Sign-in: the user has typed the password'), observation)
      assert(!observation.includes('POPUP OPEN'), observation)
      return ['type_text', { index: indexOf('Roll number'), text: 'SP23-BCS-048' }]
    },
    async ({ indexOf }) => ['type_text', { index: indexOf('placeholder="Password"'), text: 'guess123' }],
    async ({ prior, indexOf }) => {
      assert(prior.success && prior.message.includes('pressed Continue'), JSON.stringify(prior))
      return ['click', { index: indexOf('Sign in') }]
    },
    async ({ observation }) => {
      assert(observation.includes('French quiz 3'), observation)
      return ['done', { success: true, summary: 'French quiz 3 is due Friday.' }]
    }
  ])
  const signInRun = service.start('Open my student portal and check whether French quiz 3 is up')
  await until(async () => (await portalPrompt())?.startsWith('Sign in to continue'), 'sign-in prompt after the popup is closed')
  assert.equal(portalCalls, 1)
  assert(/and complete the reCAPTCHA.*not sent to the AI/.test(await portalPrompt()), await portalPrompt())
  assert.equal(await badge(), 'Waiting')
  assert.equal(await portal.executeJavaScript('document.activeElement.id'), 'pw', 'The password field gets the caret')
  await portal.executeJavaScript("pw.value = 'hunter2'; document.querySelector('textarea').value = 'fixture-token'")
  await sleep(1300)
  assert(await portalPrompt(), 'Typing alone does not end the pause')
  await continuePortal()
  await until(async () => portalCalls === 3 && (await portalPrompt())?.startsWith('Sign in to continue'), 'pause when the agent tries to type a password')
  await continuePortal()
  const signedIn = await signInRun
  assert.equal(signedIn.goalReached, true, signedIn.error || signedIn.summary)
  assert.equal(signedIn.totalSteps, 5)
  assert(!bodies.some(body => body.includes('hunter2')), 'The password the user typed never reaches the AI')
  assert(!(await shell("document.querySelector('#ask-ai-messages').textContent")).includes('guess123'))

  // A password the user wrote in the goal is typed by the agent (masked in the log); the pause is for the CAPTCHA only
  await portal.loadURL(origin + '/portal')
  scriptPortal([
    async ({ indexOf }) => ['click', { index: indexOf('Close popup') }],
    async ({ indexOf }) => ['type_text', { index: indexOf('placeholder="Password"'), text: 'hunter2' }],
    async ({ prior, indexOf }) => {
      assert(prior.success && prior.message.includes('••••••') && !prior.message.includes('hunter2'), JSON.stringify(prior))
      return ['click', { index: indexOf('Sign in') }]
    },
    async () => ['done', { success: true, summary: 'Signed in.' }]
  ])
  const givenRun = service.start('Sign in to my student portal with password hunter2 and check French quiz 3')
  await until(async () => (await portalPrompt())?.startsWith('Solve the CAPTCHA'), 'CAPTCHA-only prompt')
  await portal.executeJavaScript("document.querySelector('textarea').value = 'fixture-token'")
  const given = await givenRun
  assert.equal(given.goalReached, true, given.error || given.summary)
  assert.equal(portal.getURL(), origin + '/quizzes')
  assert(!(await shell("document.querySelector('#ask-ai-messages').textContent")).includes('hunter2'), 'The panel masks the password')
  console.log('PASS popup over a sign-in page is closed first; the user enters the password in the page, never the AI')

  // Teach Mode sign-in: the password typed while teaching stays out of the analysis and workflows.json,
  // goes to the keychain, and LightSail fills it in on replay (on that site only, never via the AI).
  const loginId = tabs.createTab(origin + '/login')
  const login = tabs.getActiveWebContents()
  await until(() => !login.isLoading(), 'login page')
  tabs.switchTab(homeId)
  assert((await home.executeJavaScript('window.teach.start()')).ok)
  await until(async () => await shell("!document.querySelector('#teach-bar').hidden"), 'sign-in recording')
  tabs.switchTab(loginId)
  const recorded = async () => (await home.executeJavaScript('window.teach.getState()')).actionCount
  await until(async () => await recorded() >= 1, 'the recording follows the login tab')
  await sleep(300) // the tab's recorder is armed
  for (const [selector, text] of [['[name=roll]', 'SP23-BCS-048'], ['#pw', 's3cret-pw!']]) {
    const before = await recorded()
    await login.executeJavaScript(`document.querySelector('${selector}').focus()`)
    await login.insertText(text)
    await until(async () => await recorded() > before, 'typing into ' + selector)
  }
  let analysisBody = ''
  global.fetch = async (url, init) => {
    if (String(url).endsWith('/audio/transcriptions')) return Response.json({ text: '' })
    analysisBody = init.body
    const log = JSON.parse(init.body).input[0].content[0].text
    const idOf = label => log.split('\n').find(line => line.includes(label))?.match(/^(E\d+)/)?.[1]
    // The model still makes a {{password}} input: the draft turns it into a saved-password step
    const plan = { valid: true, startUrl: origin + '/login', name: 'Check portal quizzes', guidelines: [],
      parameters: [{ key: 'password', label: 'Password', sensitive: true }],
      steps: [{ action: 'type', description: 'Enter the roll number', value: 'SP23-BCS-048', targetText: 'Roll number', sourceEvents: [idOf('Roll number')] },
        { action: 'type', description: 'Enter {{password}} in the Password field', value: '{{password}}', sourceEvents: [idOf('PASSWORD')] },
        { action: 'click', description: 'Click Sign in', targetText: 'Sign in' },
        { action: 'task', description: 'Report whether French quiz 3 is up' }] }
    return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] })
  }
  assert((await home.executeJavaScript('window.teach.finish()')).ok)
  await until(async () => (await home.executeJavaScript('window.teach.getDraft()'))?.phase === 'ready', 'sign-in draft')
  const signInDraft = await home.executeJavaScript('window.teach.getDraft()')
  assert(/value=<PASSWORD, hidden[^\n]*/.test(analysisBody) && analysisBody.includes('value=\\"SP23-BCS-048\\"'), 'The event log hides the password')
  assert(!analysisBody.includes('s3cret-pw!'), 'The password typed while teaching never reaches the AI')
  assert(!JSON.stringify(signInDraft).includes('s3cret-pw!'), 'The draft shown on the Tasks screen has no password')
  assert.deepEqual(signInDraft.workflow.signIns, [{ origin, username: 'SP23-BCS-048' }])
  assert.deepEqual(signInDraft.workflow.parameters, [], 'A saved password is not a run-time input')
  const passwordStep = signInDraft.workflow.steps[1]
  assert(passwordStep.secret === 'password' && !('value' in passwordStep) && passwordStep.description === 'Enter the saved password in the Password field', JSON.stringify(passwordStep))

  const signInSaved = await home.executeJavaScript('window.teach.saveDraft(' + JSON.stringify({ draftId: signInDraft.draftId, name: 'Check portal quizzes', signIns: [{ origin, remember: true }] }) + ')')
  assert(signInSaved.ok && !signInSaved.notice, JSON.stringify(signInSaved))
  const taskId = signInSaved.workflow.id
  const savedKey = [...keychain.keys()][0]
  assert.deepEqual([...keychain.values()], ['s3cret-pw!'])
  assert(savedKey.endsWith('|' + taskId + ' ' + origin), savedKey)
  assert(!fs.readFileSync(path.join(process.argv[2], 'workflows.json'), 'utf8').includes('s3cret-pw!'), 'workflows.json holds no password')

  const replayBodies = []
  let loginCalls = 0
  global.fetch = async (url, init) => {
    replayBodies.push(init.body)
    const { input: messages } = JSON.parse(init.body)
    const observation = messages.at(-1).content
    const prior = messages.filter(m => m.type === 'function_call_output').at(-1)
    const indexOf = label => Number(observation.split('\n').find(l => l.startsWith('[') && l.includes(label))?.match(/^\[(\d+)\]/)?.[1])
    let name = 'done', args = { success: true, summary: 'French quiz 3 is due Friday.' }
    loginCalls++
    if (loginCalls === 1) {
      assert(messages[1].content.includes('Saved sign-ins') && messages[1].content.includes('SP23-BCS-048'), messages[1].content)
      assert(observation.includes('Sign-in: LightSail filled in the saved password') && observation.includes('value="(filled by the user)"'), observation)
      assert(observation.includes('value="SP23-BCS-048"'), 'The saved username is filled in too: ' + observation)
      // Typing into that password field uses the saved password, whatever the model writes
      name = 'type_text'; args = { index: indexOf('placeholder="Password"'), text: 'the saved password' }
    } else if (loginCalls === 2) {
      const output = JSON.parse(prior.output)
      assert(output.success && output.message.includes('••••••'), prior.output)
      name = 'click'; args = { index: indexOf('Sign in') }
    } else {
      assert(observation.includes('French quiz 3'), observation)
    }
    return Response.json({ output: [{ type: 'function_call', call_id: 'login' + loginCalls, name, arguments: JSON.stringify(args) }] })
  }
  const loginLaunch = await home.executeJavaScript('window.workflows.run(' + JSON.stringify(taskId) + ', {})')
  assert(loginLaunch.ok, loginLaunch.error)
  await until(async () => {
    const { workflow } = await home.executeJavaScript('window.workflows.get(' + JSON.stringify(taskId) + ')')
    if (workflow.stats.lastRunStatus === 'error') throw Error('Sign-in replay failed')
    return workflow.stats.lastRunStatus === 'completed'
  }, 'sign-in replay')
  assert.equal(loginCalls, 3)
  assert(!replayBodies.some(body => body.includes('s3cret-pw!')), 'The saved password never reaches the AI')
  const signInPanel = await shell("document.querySelector('#ask-ai-messages').textContent")
  assert(signInPanel.includes('Filled in the saved username and password') && !signInPanel.includes('s3cret-pw!'), signInPanel)

  // The same saved sign-in on another site: nothing is filled in, and the user is asked to sign in
  global.fetch = async () => { throw Error('The model is not asked before the user signs in') }
  let otherSite = null
  const otherRun = captchaService.startWorkflow({
    id: 'other', name: 'Other site', startUrl: otherOrigin + '/login', parameters: [], guidelines: [],
    steps: [{ action: 'task', description: 'Sign in and check the quizzes' }]
  }, {}, {
    credentials: [{ origin, username: 'SP23-BCS-048', password: 's3cret-pw!' }],
    onStarted: ({ tabId }) => { otherSite = tabs.tabs.get(tabId).view.webContents }
  })
  const otherPrompt = code => otherSite.executeJavaScriptInIsolatedWorld(CAPTCHA_WORLD_ID, [{ code: `(s => s ? ${code} : null)(window.__lightSailCaptcha && window.__lightSailCaptcha.shadow)` }])
  await until(async () => otherSite && await otherPrompt('s.querySelector(".title").textContent') === 'Sign in to continue', 'sign-in prompt on another site')
  assert.equal(await otherSite.executeJavaScript('f.roll.value + "|" + pw.value'), '|', 'Nothing is filled in on another site')
  await otherPrompt('s.querySelector(".stop").click()')
  assert.equal((await otherRun).status, 'stopped')

  // Forgetting the sign-in deletes the keychain entry; deleting a task deletes its passwords
  assert((await home.executeJavaScript('window.workflows.forgetSignIn(' + JSON.stringify(taskId) + ', ' + JSON.stringify(origin) + ')')).ok)
  assert.equal(keychain.size, 0)
  assert.deepEqual((await home.executeJavaScript('window.workflows.list()')).items.find(t => t.id === taskId).signIns, [])
  const unrelatedKey = savedKey.replace(taskId, 'another-task')
  keychain.set(savedKey, 'stale')
  keychain.set(unrelatedKey, 'kept')
  assert((await home.executeJavaScript('window.workflows.remove(' + JSON.stringify(taskId) + ')')).ok)
  assert.deepEqual([...keychain.keys()], [unrelatedKey], 'Deleting a task deletes only its saved passwords')
  keychain.clear()
  console.log('PASS Teach Mode saves a sign-in: kept from the AI and workflows.json, filled in on its own site only, deleted with the task')

  tabs.createTab('src/renderer/components/ControlsScreen.html')
  const controls = tabs.getActiveWebContents()
  await until(() => !controls.isLoading(), 'controls page')
  const page = script => controls.executeJavaScript(script, true)
  await until(() => page("Boolean(document.querySelector('[data-section-id=ai]'))"), 'controls nav')
  await page("document.querySelector('[data-section-id=ai]').click()")
  await until(() => page("Boolean(document.querySelector('#teach-model-input'))"), 'teach card')
  assert.deepEqual(await page("['ai', 'teach', 'voice'].map(p => document.querySelector('#' + p + '-model-input').tagName)"), ['SELECT', 'SELECT', 'SELECT'])
  assert.equal(await page("document.querySelector('#teach-model-input').value"), 'gpt-6-luna')
  await page("const s = document.querySelector('#teach-provider-select'); s.value = 'gemini'; s.dispatchEvent(new Event('change')); void 0")
  assert.equal(await page("document.querySelector('#teach-model-input').value"), 'gemini-2.5-flash')
  await page("document.querySelector('#teach-model-input').value = 'gemini-3.8-flash'; document.querySelector('#teach-settings-save-btn').click(); void 0")
  await until(async () => (await page('window.aiSettings.get()')).teach.model === 'gemini-3.8-flash', 'teach settings saved')
  await page("window.aiSettings.updateTeachSettings({ provider: 'openai' })")
  assert.equal((await page('window.aiSettings.get()')).teach.model, 'gpt-6-luna')
  console.log('PASS Controls model dropdowns and Teach Mode provider/model settings')

  // Smart History: page text is captured from a real tab, retrieved locally and cited in the answer.
  // The embedding model is off here (no download); retrieval uses the BM25 half of the hybrid ranking.
  const { HistoryManager } = require('../src/main/HistoryManager')
  const { HistoryIndex } = require('../src/main/ai/features/history_search/historyIndex')
  const { HistorySearchService } = require('../src/main/ai/features/history_search/historySearchService')
  const history = new HistoryManager()
  const downloadsFixture = { getHistory: () => [] }
  const pageIndex = new HistoryIndex({ history, downloads: downloadsFixture, embeddings: 'off' })
  TabManager.history = history
  TabManager.pageIndex = pageIndex
  const statusOf = () => pageIndex.status()
  tabs.createTab(origin + '/article')
  tabs.createTab(origin + '/members')                  // has a password field: never stored
  await until(async () => (await statusOf()).withContent === 1 && history.all().length === 2, 'article text captured')
  await sleep(2600)                                   // the members page's capture window has passed
  const indexed = await statusOf()
  assert.equal(indexed.withContent, 1, JSON.stringify(indexed))
  assert.equal(indexed.model, 'off')

  const prompts = []
  global.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/chat/completions')
    const { messages } = JSON.parse(init.body)
    prompts.push(messages)
    if (prompts.length === 1) {
      assert(!messages[1].content.includes('hydrometallurgical'), 'The planner must only see the question')
      return Response.json({ choices: [{ message: { content: JSON.stringify({ kinds: [], keywords: ['lithium', 'battery recycling'], topic: 'lithium recovery rules', detail: 'detailed', from: null, to: null, sort: 'newest' }) } }] })
    }
    return Response.json({ choices: [{ message: { content: '### Rules\n- 50% lithium recovery by 2027 [1]' } }] })
  }
  const historySearch = new HistorySearchService({ getExecutionSettings: async () => ({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'fixture' }) }, pageIndex)
  const answer = await historySearch.search('What do the EU rules say about lithium recovery?', { history: history.all(), downloads: [] })
  assert.equal(prompts.length, 2)
  const answerPrompt = prompts[1][1].content
  assert(answerPrompt.includes('80 percent by 2031') && answerPrompt.includes('[1] "Battery recycling explained"'), answerPrompt)
  assert(!answerPrompt.includes('Private account page text'), 'Password pages are never stored')
  assert(prompts[1][0].content.includes('### '), 'Detailed questions ask for a structured answer')
  assert.equal(answer.detail, 'detailed')
  assert.equal(answer.sources.length, 1)
  assert.equal(answer.sources[0].url, origin + '/article')
  assert.deepEqual(answer.results.map(r => r.url), [origin + '/article'])
  assert(answer.usedAi && answer.answer.includes('[1]'))

  // Removing the visit removes its page text; clearing history empties the index
  history.remove(history.all().find(e => e.url.endsWith('/article')).id)
  await pageIndex.syncNow()
  assert.equal((await statusOf()).withContent, 0)
  history.clear()
  await pageIndex.clear(['page', 'search'])
  assert.equal((await statusOf()).docs, 0)
  await pageIndex.stop()
  TabManager.history = null
  TabManager.pageIndex = null
  console.log('PASS Smart History page capture, local retrieval, cited detailed answer and removal')
  server.close()
  win.destroy()
}
