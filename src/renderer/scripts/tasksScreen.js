/**
 * Tasks screen: lists saved Teach Mode workflows, runs them, and shows the
 * review/save dialog for a freshly analyzed recording or upload.
 * Uses window.workflows and window.teach (viewPreload.js, internal pages only).
 */

(function () {
  const grid = document.getElementById('task-grid')
  const emptyState = document.getElementById('empty-state')
  const searchInput = document.getElementById('task-search')
  const toastEl = document.getElementById('toast')
  const draftOverlay = document.getElementById('draft-overlay')
  const draftTitle = document.getElementById('draft-title')
  const draftBody = document.getElementById('draft-body')
  const draftActions = document.getElementById('draft-actions')
  const stepsOverlay = document.getElementById('steps-overlay')
  const stepsTitle = document.getElementById('steps-title')
  const stepsBody = document.getElementById('steps-body')

  if (!window.workflows || !window.teach) {
    grid.textContent = 'Tasks are unavailable on this page.'
    return
  }

  const ui = {
    items: [],
    filter: '',
    runningId: null,
    menuId: null,
    renamingId: null,
    runFormId: null,
    confirmDeleteId: null,
    draft: null,
    draftRenderKey: '',
    removedSteps: new Set()
  }

  // ── Helpers ───────────────────────────────────────────────

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue
      if (k === 'class') node.className = v
      else if (k === 'text') node.textContent = v
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v)
      else node.setAttribute(k, v === true ? '' : String(v))
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
    }
    return node
  }

  let toastTimer = null
  function toast(message, isError = false) {
    clearTimeout(toastTimer)
    toastEl.textContent = message
    toastEl.classList.toggle('error', isError)
    toastEl.hidden = false
    toastTimer = setTimeout(() => { toastEl.hidden = true }, isError ? 7000 : 3500)
  }

  function timeAgo(ts) {
    if (!ts) return ''
    const s = Math.max(1, Math.floor((Date.now() - ts) / 1000))
    if (s < 60) return 'just now'
    const m = Math.floor(s / 60)
    if (m < 60) return `${m}m ago`
    const h = Math.floor(m / 60)
    if (h < 24) return `${h}h ago`
    const d = Math.floor(h / 24)
    return d < 30 ? `${d}d ago` : new Date(ts).toLocaleDateString()
  }

  function faviconFor(host) {
    const img = el('img', { class: 'task-favicon', alt: '', src: host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64` : '' })
    img.addEventListener('error', () => { img.removeAttribute('src') })
    return img
  }

  /** Renders text with {{param}} placeholders as chips. */
  function withParamChips(text, labels = {}) {
    const frag = document.createDocumentFragment()
    const re = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g
    let last = 0
    let m
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)))
      frag.appendChild(el('span', { class: 'param-chip', text: labels[m[1]] || m[1] }))
      last = m.index + m[0].length
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)))
    return frag
  }

  const SECRET_BADGES = { password: 'Saved password, filled by LightSail', code: 'You enter the code' }

  /** Step text plus, for steps decided on each run, the rule the AI will use. */
  function stepBody(step, labels) {
    return el('span', { class: 'step-text' },
      withParamChips(step.description, labels),
      step.secret ? el('span', { class: 'step-rule' }, el('span', { class: 'step-badge secret', text: SECRET_BADGES[step.secret] })) : null,
      step.dynamic ? el('span', { class: 'step-rule' },
        el('span', { class: 'step-badge', text: 'Decided each run' }),
        step.selectionRule ? withParamChips(step.selectionRule, labels) : null
      ) : null,
      step.output ? el('span', { class: 'step-output', text: `Keeps: ${step.output}` }) : null
    )
  }

  const siteOf = origin => String(origin || '').replace(/^https?:\/\//, '')

  /** "user@example.com on example.com" (or just the site when no username was typed). */
  function signInLabel(signIn) {
    return signIn.username ? `${signIn.username} on ${siteOf(signIn.origin)}` : siteOf(signIn.origin)
  }

  function guidelinesSection(guidelines) {
    if (!guidelines?.length) return null
    return el('section', {},
      el('h3', { class: 'section-title', text: 'Rules for every run' }),
      el('ul', { class: 'guideline-list' }, guidelines.map(g => el('li', { text: g }))))
  }

  // ── Task list ─────────────────────────────────────────────

  async function loadTasks() {
    const res = await window.workflows.list()
    if (res && res.ok === false) {
      toast(res.error || 'Could not load tasks.', true)
      return
    }
    ui.items = res?.items || []
    renderTasks()
  }

  function lastRunLabel(task) {
    if (ui.runningId === task.id) return el('span', { class: 'running', text: 'Running in a new tab…' })
    const st = task.stats || {}
    if (!st.lastRunAt) return el('span', { text: 'Never run' })
    const status = st.lastRunStatus
    const mark = status === 'completed' ? el('span', { class: 'ok', text: ' ✓' })
      : status === 'stopped' ? el('span', { text: ' (stopped)' })
        : el('span', { class: 'fail', text: ' ✕' })
    return el('span', {}, `Last run ${timeAgo(st.lastRunAt)}`, mark)
  }

  function renderTasks() {
    const q = ui.filter.trim().toLowerCase()
    const items = ui.items.filter(t => !q || `${t.name} ${t.description} ${t.siteHost}`.toLowerCase().includes(q))

    grid.replaceChildren(...items.map(renderCard))
    emptyState.hidden = ui.items.length > 0
    grid.hidden = ui.items.length === 0
    if (ui.items.length && !items.length) {
      grid.hidden = false
      grid.replaceChildren(el('p', { class: 'task-meta', text: 'No tasks match your search.' }))
    }
  }

  function renderCard(task) {
    const running = ui.runningId === task.id
    const anyRunning = Boolean(ui.runningId)
    const inputs = (task.parameters || []).length

    const titleRow = el('div', { class: 'task-title-row' }, faviconFor(task.siteHost))
    if (ui.renamingId === task.id) {
      const input = el('input', { class: 'task-name-input', value: task.name, maxlength: '60', 'aria-label': 'Task name' })
      const commit = async () => {
        const name = input.value.trim()
        ui.renamingId = null
        if (name && name !== task.name) {
          const res = await window.workflows.update(task.id, { name })
          if (res?.ok === false) toast(res.error, true)
        } else {
          renderTasks()
        }
      }
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') { ui.renamingId = null; renderTasks() }
      })
      input.addEventListener('blur', commit)
      titleRow.appendChild(input)
      setTimeout(() => { input.focus(); input.select() }, 0)
    } else {
      titleRow.appendChild(el('h3', { class: 'task-name', title: task.name, text: task.name }))
    }
    titleRow.appendChild(el('button', {
      class: 'icon-btn',
      title: 'More',
      'aria-label': `More options for ${task.name}`,
      onclick: (e) => {
        e.stopPropagation()
        ui.menuId = ui.menuId === task.id ? null : task.id
        renderTasks()
      }
    }, '⋯'))

    const metaParts = [`${task.stepCount} step${task.stepCount === 1 ? '' : 's'}`]
    if (task.siteHost) metaParts.push(task.siteHost.replace(/^www\./, ''))
    if (inputs) metaParts.push(`${inputs} input${inputs === 1 ? '' : 's'}`)
    const signIns = task.signIns || []
    if (signIns.length) metaParts.push(signIns.length === 1 ? 'saved sign-in' : `${signIns.length} saved sign-ins`)

    const card = el('article', { class: `task-card${running ? ' is-running' : ''}` },
      titleRow,
      task.description ? el('p', { class: 'task-desc', title: task.description, text: task.description }) : null,
      el('div', { class: 'task-meta', text: metaParts.join(' · ') })
    )

    if (ui.confirmDeleteId === task.id) {
      card.appendChild(el('div', { class: 'inline-confirm' },
        'Delete this task?',
        el('button', { class: 'btn small danger', onclick: () => deleteTask(task.id) }, 'Delete'),
        el('button', { class: 'btn small', onclick: () => { ui.confirmDeleteId = null; renderTasks() } }, 'Cancel')
      ))
    }

    if (ui.runFormId === task.id && !running) {
      card.appendChild(renderRunForm(task))
    } else {
      const runBtn = running
        ? el('button', { class: 'btn small danger', onclick: stopRun }, '■ Stop')
        : el('button', {
          class: 'btn small primary',
          disabled: anyRunning,
          title: anyRunning ? 'Another task is running' : 'Run this task',
          onclick: () => startRun(task)
        }, '▶ Run')
      card.appendChild(el('div', { class: 'task-footer' },
        el('span', { class: 'task-last-run' }, lastRunLabel(task)),
        runBtn
      ))
    }

    if (ui.menuId === task.id) {
      card.appendChild(el('div', { class: 'task-menu', role: 'menu', onclick: (e) => e.stopPropagation() },
        el('button', { role: 'menuitem', onclick: () => { ui.menuId = null; ui.renamingId = task.id; renderTasks() } }, 'Rename'),
        el('button', { role: 'menuitem', onclick: () => { ui.menuId = null; renderTasks(); showSteps(task.id) } }, 'View steps'),
        signIns.map(s => el('button', {
          role: 'menuitem',
          title: `Delete the saved password for ${signInLabel(s)}`,
          onclick: () => { ui.menuId = null; forgetSignIn(task, s) }
        }, signIns.length === 1 ? 'Forget saved sign-in' : `Forget sign-in for ${siteOf(s.origin)}`)),
        el('button', { role: 'menuitem', class: 'danger', onclick: () => { ui.menuId = null; ui.confirmDeleteId = task.id; renderTasks() } }, 'Delete')
      ))
    }
    return card
  }

  function renderRunForm(task) {
    const inputs = {}
    const errorEl = el('div', { class: 'field-error', hidden: true })
    const fields = task.parameters.map(p => {
      const id = `param-${task.id}-${p.key}`
      const input = el('input', {
        id,
        type: p.sensitive ? 'password' : 'text',
        value: p.sensitive ? '' : (p.defaultValue || ''),
        autocomplete: 'off'
      })
      inputs[p.key] = input
      return el('div', { class: 'field' },
        el('label', { for: id, text: p.label }),
        input,
        p.sensitive ? el('span', { class: 'hint', text: 'Not saved. Asked every run.' }) : null
      )
    })

    const submit = async () => {
      const params = {}
      for (const p of task.parameters) {
        params[p.key] = inputs[p.key].value
        if (p.sensitive && !params[p.key]) {
          errorEl.textContent = `${p.label} is required.`
          errorEl.hidden = false
          inputs[p.key].focus()
          return
        }
      }
      await runTask(task, params)
    }

    const form = el('form', { class: 'run-form', onsubmit: (e) => { e.preventDefault(); submit() } },
      fields,
      errorEl,
      el('div', { class: 'run-form-actions' },
        el('button', { type: 'button', class: 'btn small', onclick: () => { ui.runFormId = null; renderTasks() } }, 'Cancel'),
        el('button', { type: 'submit', class: 'btn small primary' }, '▶ Start')
      )
    )
    setTimeout(() => { Object.values(inputs)[0]?.focus() }, 0)
    return form
  }

  function startRun(task) {
    if ((task.parameters || []).length) {
      ui.runFormId = task.id
      renderTasks()
    } else {
      runTask(task, {})
    }
  }

  async function runTask(task, params) {
    ui.runFormId = null
    ui.runningId = task.id
    renderTasks()
    const res = await window.workflows.run(task.id, params)
    if (!res || res.ok === false) {
      ui.runningId = null
      renderTasks()
      toast(res?.error || 'Could not start the task.', true)
    }
  }

  async function stopRun() {
    await window.workflows.stop()
  }

  async function forgetSignIn(task, signIn) {
    const res = await window.workflows.forgetSignIn(task.id, signIn.origin)
    if (res?.ok === false) toast(res.error, true)
    else toast(`Forgot the saved password for ${siteOf(signIn.origin)}. The task will ask you to sign in.`)
  }

  async function deleteTask(id) {
    ui.confirmDeleteId = null
    const res = await window.workflows.remove(id)
    if (res?.ok === false) toast(res.error, true)
    else toast('Task deleted.')
  }

  async function showSteps(id) {
    const res = await window.workflows.get(id)
    const wf = res?.workflow
    if (!wf) { toast('Task not found.', true); return }
    const labels = Object.fromEntries((wf.parameters || []).map(p => [p.key, p.label]))
    stepsTitle.textContent = wf.name
    stepsBody.replaceChildren(...[ // absent sections are null: replaceChildren would print "null"
      el('p', { class: 'task-meta', text: `Starts at ${wf.startUrl}` }),
      (wf.signIns || []).length ? el('section', {},
        el('h3', { class: 'section-title', text: 'Saved sign-in' }),
        el('ul', { class: 'guideline-list' }, wf.signIns.map(s => el('li', { text: `${signInLabel(s)} (password in your system keychain)` })))) : null,
      guidelinesSection(wf.guidelines),
      el('ol', { class: 'step-list' }, wf.steps.map((s, i) => el('li', { class: 'step-item' },
        el('span', { class: 'step-num', text: String(i + 1) }),
        stepBody(s, labels)
      )))
    ].filter(Boolean))
    stepsOverlay.hidden = false
  }

  document.getElementById('steps-close').addEventListener('click', () => { stepsOverlay.hidden = true })
  stepsOverlay.addEventListener('click', (e) => { if (e.target === stepsOverlay) stepsOverlay.hidden = true })

  // ── Draft (review & save) ─────────────────────────────────

  function renderDraft(draft) {
    ui.draft = draft
    if (!draft) {
      draftOverlay.hidden = true
      ui.draftRenderKey = ''
      return
    }
    // Avoid wiping the user's edits when only non-visual fields change
    const key = `${draft.draftId}|${draft.phase}|${draft.retryNote || ''}|${draft.error || ''}`
    if (key === ui.draftRenderKey && !draftOverlay.hidden) return
    if (!ui.draftRenderKey.startsWith(draft.draftId)) ui.removedSteps = new Set()
    ui.draftRenderKey = key
    draftOverlay.hidden = false

    const busy = ['uploading', 'processing', 'analyzing'].includes(draft.phase)
    if (busy) {
      draftTitle.textContent = 'Learning your task'
      const label = draft.phase === 'uploading' ? `Uploading ${draft.fileName || 'video'}…`
        : draft.phase === 'processing' ? 'Gemini is processing the video…'
          : draft.source === 'upload' ? 'Analyzing the video…'
            : `Analyzing ${draft.actionCount || 0} recorded action${draft.actionCount === 1 ? '' : 's'}…`
      draftBody.replaceChildren(el('div', { class: 'status-block' },
        el('div', { class: 'spinner', 'aria-hidden': 'true' }),
        el('div', { text: label }),
        draft.retryNote ? el('div', { class: 'note', text: draft.retryNote }) : el('div', { class: 'note', text: 'This usually takes a few seconds.' })
      ))
      draftActions.replaceChildren(el('button', { class: 'btn', onclick: () => discardDraft() }, 'Cancel'))
      return
    }

    if (draft.phase === 'invalid') {
      draftTitle.textContent = "Couldn't find a repeatable task"
      draftBody.replaceChildren(el('div', { class: 'status-block' },
        el('div', { text: draft.reason || 'No repeatable task was found in this recording.' })
      ))
      draftActions.replaceChildren(
        el('button', { class: 'btn', onclick: () => discardDraft() }, 'Discard'),
        draft.source === 'recording'
          ? el('button', { class: 'btn primary', onclick: teachAgain }, 'Teach again')
          : el('button', { class: 'btn primary', onclick: uploadRecording }, 'Upload another')
      )
      return
    }

    if (draft.phase === 'error') {
      draftTitle.textContent = 'Analysis failed'
      draftBody.replaceChildren(el('div', { class: 'status-block error' }, el('div', { text: draft.error || 'Something went wrong.' })))
      const actions = [el('button', { class: 'btn', onclick: () => discardDraft() }, 'Discard')]
      if (draft.errorCode === 'no_teach_key') {
        actions.push(el('button', { class: 'btn', onclick: () => window.open('ControlsScreen.html') }, 'Open Controls'))
      }
      actions.push(el('button', { class: 'btn primary', onclick: retryDraft }, 'Retry analysis'))
      draftActions.replaceChildren(...actions)
      return
    }

    // phase === 'ready'
    renderReadyDraft(draft)
  }

  function renderReadyDraft(draft) {
    const wf = draft.workflow
    draftTitle.textContent = 'New task'
    const labels = Object.fromEntries(wf.parameters.map(p => [p.key, p.label]))

    const nameInput = el('input', { id: 'draft-name', value: wf.name, maxlength: '60', autocomplete: 'off' })
    const descInput = el('input', { id: 'draft-desc', value: wf.description || '', maxlength: '160', autocomplete: 'off' })
    const nameError = el('div', { class: 'field-error', hidden: true, text: 'Please give this task a name.' })

    const paramInputs = {}
    const paramSection = wf.parameters.length
      ? el('section', {},
        el('h3', { class: 'section-title', text: 'Inputs (asked each run)' }),
        wf.parameters.map(p => {
          const labelInput = el('input', { value: p.label, maxlength: '60', 'aria-label': 'Input label' })
          const defInput = p.sensitive
            ? el('input', { value: '', disabled: true, placeholder: 'Asked every run, never saved' })
            : el('input', { value: p.defaultValue || '', 'aria-label': `Default value for ${p.label}` })
          paramInputs[p.key] = { labelInput, defInput }
          return el('div', { class: 'param-row field' }, labelInput, defInput)
        }))
      : null

    // Passwords typed while teaching: saved to the system keychain unless unticked
    const signInBoxes = {}
    const signInSection = (wf.signIns || []).length
      ? el('section', {},
        el('h3', { class: 'section-title', text: 'Sign-in' }),
        wf.signIns.map(s => {
          const id = `signin-${s.origin.replace(/[^a-z0-9]+/gi, '-')}`
          const box = el('input', { type: 'checkbox', id, checked: true })
          signInBoxes[s.origin] = box
          return el('label', { class: 'signin-row', for: id },
            box,
            el('span', { class: 'signin-text' },
              el('span', { text: `Save the password for ${signInLabel(s)}` }),
              el('span', { class: 'hint', text: 'LightSail signs in for you on future runs. The password stays in your system keychain and is never sent to the AI.' })))
        }))
      : null

    const stepList = el('ol', { class: 'step-list' })
    const renderSteps = () => {
      const remaining = wf.steps.filter(s => !ui.removedSteps.has(s.id))
      stepTitle.textContent = `Steps (${remaining.length})`
      stepList.replaceChildren(...remaining.map((s, i) => el('li', { class: 'step-item' },
        el('span', { class: 'step-num', text: String(i + 1) }),
        stepBody(s, labels),
        remaining.length > 1 ? el('button', {
          class: 'icon-btn',
          title: 'Remove step',
          'aria-label': `Remove step ${i + 1}`,
          onclick: () => { ui.removedSteps.add(s.id); renderSteps() }
        }, '✕') : null
      )))
    }
    const stepTitle = el('h3', { class: 'section-title' })
    renderSteps()

    draftBody.replaceChildren(...[ // absent sections are null: replaceChildren would print "null"
      el('div', { class: 'draft-top' },
        draft.thumbnail ? el('img', { class: 'draft-thumb', src: draft.thumbnail, alt: 'Screenshot from the recording' }) : null,
        el('div', { class: 'draft-fields' },
          el('div', { class: 'field' }, el('label', { for: 'draft-name', text: 'Name' }), nameInput, nameError),
          el('div', { class: 'field' }, el('label', { for: 'draft-desc', text: 'Description' }), descInput),
          el('div', { class: 'task-meta', text: `Starts at ${wf.siteHost || wf.startUrl}` })
        )
      ),
      paramSection,
      signInSection,
      guidelinesSection(wf.guidelines),
      el('section', {}, stepTitle, stepList)
    ].filter(Boolean))

    const save = async () => {
      const name = nameInput.value.trim()
      if (!name) {
        nameError.hidden = false
        nameInput.focus()
        return
      }
      saveBtn.disabled = true
      const res = await window.teach.saveDraft({
        draftId: draft.draftId,
        name,
        description: descInput.value.trim(),
        parameters: wf.parameters.map(p => ({
          key: p.key,
          label: paramInputs[p.key]?.labelInput.value.trim() || p.label,
          defaultValue: p.sensitive ? '' : (paramInputs[p.key]?.defInput.value ?? p.defaultValue)
        })),
        removedStepIds: [...ui.removedSteps],
        signIns: Object.entries(signInBoxes).map(([origin, box]) => ({ origin, remember: box.checked }))
      })
      saveBtn.disabled = false
      if (!res || res.ok === false) {
        toast(res?.error || 'Could not save the task.', true)
      } else if (res.notice) {
        toast(`Saved “${res.workflow.name}”. ${res.notice}`, true)
      } else {
        toast(`Saved “${res.workflow.name}”.`)
      }
    }

    nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') save() })
    const saveBtn = el('button', { class: 'btn primary', onclick: save }, 'Save task')
    draftActions.replaceChildren(el('button', { class: 'btn', onclick: () => discardDraft() }, 'Discard'), saveBtn)
    setTimeout(() => { nameInput.focus(); nameInput.select() }, 0)
  }

  async function discardDraft() {
    if (!ui.draft) return
    await window.teach.discardDraft(ui.draft.draftId)
  }

  async function retryDraft() {
    if (!ui.draft) return
    const res = await window.teach.retryDraft(ui.draft.draftId)
    if (res?.ok === false) toast(res.error, true)
  }

  async function teachAgain() {
    if (!ui.draft) return
    const res = await window.teach.teachAgain(ui.draft.draftId)
    if (res?.ok === false) toast(res.error, true)
  }

  async function uploadRecording() {
    const res = await window.teach.upload()
    if (res && res.ok === false && !res.canceled && res.error) toast(res.error, true)
  }

  // ── Wiring ────────────────────────────────────────────────

  document.getElementById('upload-btn').addEventListener('click', uploadRecording)
  document.getElementById('empty-upload-btn').addEventListener('click', uploadRecording)
  searchInput.addEventListener('input', () => { ui.filter = searchInput.value; renderTasks() })
  document.addEventListener('click', () => {
    if (ui.menuId) { ui.menuId = null; renderTasks() }
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !stepsOverlay.hidden) stepsOverlay.hidden = true
  })

  window.workflows.onChanged(() => loadTasks())
  window.workflows.onRunStarted((data) => {
    ui.runningId = data?.workflowId || null
    renderTasks()
  })
  window.workflows.onRunFinished((data) => {
    ui.runningId = null
    if (data?.status === 'error' && data.error) toast(`Task failed: ${data.error}`, true)
    loadTasks()
  })
  window.teach.onDraft(renderDraft)

  // Initial load
  loadTasks()
  window.workflows.getRunning().then(res => {
    if (res?.workflowId) { ui.runningId = res.workflowId; renderTasks() }
  }).catch(() => {})
  window.teach.getDraft().then(d => renderDraft(d && d.ok === false ? null : d)).catch(() => {})
})()
