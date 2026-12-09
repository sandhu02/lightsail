/**
 * Word / Excel export for the Ask AI panel (answers) and Auto Navigate (files a run saved).
 * Files are built in the main process (officeDocuments.js) and saved to Downloads.
 */
(function initGeneratedFiles() {
  const TABLE_RE = /^\s*\|.*\|\s*\r?\n\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/m
  const FILE_ICONS = {
    docx: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 1.5h5.5L13 5v9.5H4z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6 8h5M6 10.5h5M6 5.5h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    xlsx: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2 6.5h12M2 10h12M6.5 2.5v11" stroke="currentColor" stroke-width="1.3"/></svg>'
  }
  const FOLDER_ICON = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.5 1.6h5.9a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>'

  const kindOf = fileName => (/\.xlsx$/i.test(fileName) ? 'xlsx' : 'docx')
  const hasTable = text => TABLE_RE.test(text || '')

  /** A "file.docx · Open · Show in folder" chip for a saved file. */
  function renderChip({ fileName, savePath }) {
    const chip = document.createElement('div')
    chip.className = `generated-file kind-${kindOf(fileName)}`

    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'generated-file-open'
    open.title = `Open ${fileName}`
    open.innerHTML = FILE_ICONS[kindOf(fileName)]
    const name = document.createElement('span')
    name.textContent = fileName
    open.appendChild(name)
    open.addEventListener('click', () => window.ai.openDocument(savePath).catch(err => showError(chip, err)))

    const show = document.createElement('button')
    show.type = 'button'
    show.className = 'generated-file-show'
    show.title = 'Show in folder'
    show.setAttribute('aria-label', `Show ${fileName} in folder`)
    show.innerHTML = FOLDER_ICON
    show.addEventListener('click', () => window.ai.showDocument(savePath).catch(err => showError(chip, err)))

    chip.append(open, show)
    return chip
  }

  function showError(container, err) {
    let note = container.querySelector('.generated-file-error')
    if (!note) {
      note = document.createElement('span')
      note.className = 'generated-file-error'
      container.appendChild(note)
    }
    note.textContent = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  }

  async function save(format, title, content, container) {
    const result = await window.ai.saveDocument(format, title, content)
    container.querySelectorAll(`.generated-file-error`).forEach(el => el.remove())
    container.appendChild(renderChip(result))
    return result
  }

  function makeTitle(prompt, answer) {
    const heading = /^\s*#{1,3}\s+(.+)$/m.exec(answer || '')
    const source = heading ? heading[1] : (prompt || 'AI answer')
    const cleaned = source.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()
    return (cleaned.length > 60 ? cleaned.slice(0, 57).trimEnd() + '…' : cleaned) || 'AI answer'
  }

  /**
   * Adds "Word" / "Excel" export buttons under an AI answer.
   * When the prompt explicitly asked for a Word or Excel file, that file is saved straight away.
   */
  function attachExportActions(messageEl, answer, prompt) {
    if (!window.ai?.saveDocument || !answer || !answer.trim()) return
    const title = makeTitle(prompt, answer)
    const bar = document.createElement('div')
    bar.className = 'ai-export-bar'
    const files = document.createElement('div')
    files.className = 'ai-export-files'

    const formats = [['docx', 'Word']]
    if (hasTable(answer)) formats.push(['xlsx', 'Excel'])
    const buttons = {}
    for (const [format, label] of formats) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ai-export-btn'
      button.title = format === 'xlsx' ? 'Save the table(s) as an Excel workbook in Downloads' : 'Save this answer as a Word document in Downloads'
      button.innerHTML = FILE_ICONS[format] + `<span>${label}</span>`
      button.addEventListener('click', async () => {
        button.disabled = true
        try { await save(format, title, answer, files) } catch (err) { showError(files, err) } finally { button.disabled = false }
      })
      buttons[format] = button
      bar.appendChild(button)
    }
    messageEl.after(bar, files)

    // Naming the file type ("in a word document", "as an excel sheet", ".docx") is enough on its own;
    // a bare "word"/"excel" only counts together with an action verb.
    const text = prompt || ''
    const asked = /\b(make|create|generate|export|save|give|convert|prepare|build|download|put|write|draft|compose|produce|turn|format)\b/i.test(text)
    const wantsExcel = /\b(excel\s+(file|sheet|spreadsheet|workbook|document)|xlsx|spreadsheet|workbook)\b/i.test(text) ||
      (asked && /\bexcel\b/i.test(text))
    const wantsWord = /\b(word\s+(doc|docs|document|file)|ms\s+word|microsoft\s+word|docx)\b|\.docx?\b/i.test(text) ||
      (asked && /\b(in|as|to|into)\s+(a\s+)?word\b/i.test(text))
    if (wantsExcel && buttons.xlsx) buttons.xlsx.click()
    else if (wantsExcel) showError(files, 'This answer has no table to put in a spreadsheet. Ask for the data as a table.')
    else if (wantsWord) buttons.docx.click()
  }

  /** Extra instruction sent with a prompt that asks for a spreadsheet, so the answer carries a table. */
  function formatHint(prompt) {
    return /\b(excel|xlsx|spreadsheet|workbook|csv)\b/i.test(prompt || '')
      ? '\n\n(Format the data as a Markdown table with a header row; it will be exported to Excel.)'
      : ''
  }

  window.lightSailFiles = { renderChip, attachExportActions, hasTable, formatHint }
})()
