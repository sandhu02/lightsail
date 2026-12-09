/**
 * Office document generation shared by Ask AI and Auto-Nav.
 * Builds Word (.docx) and Excel (.xlsx) packages from Markdown-ish text with no
 * native dependencies (fflate zips the OOXML parts), and saves them to Downloads.
 */

const fs = require('fs')
const path = require('path')
const { app } = require('electron')
const { zipSync, strToU8 } = require('fflate')

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MAX_BODY = 200000
const MAX_ROWS = 5000
const MAX_COLS = 60

// ── helpers ─────────────────────────────────────────────────────────────

function escapeXml(text) {
  return String(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function safeFileName(title, extension) {
  const base = String(title || 'Document').trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/, '')
    .slice(0, 100) || 'Document'
  return base + extension
}

function requireText(value, label, max) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`A document needs a ${label}.`)
  if (value.length > max) throw new Error(`The ${label} exceeds the size limit.`)
  return value.trim()
}

/** Splits **bold**, *italic* / _italic_, `code` and [text](url) into styled runs. */
function inlineRuns(text) {
  const runs = []
  const pattern = /(\*\*|__)(.+?)\1|(\*|_)(?!\s)(.+?)\3(?!\w)|`([^`]+)`|\[([^\]]+)\]\((https?:[^)\s]+)\)/g
  let last = 0
  let match
  while ((match = pattern.exec(text))) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index) })
    if (match[2] !== undefined) runs.push({ text: match[2], bold: true })
    else if (match[4] !== undefined) runs.push({ text: match[4], italic: true })
    else if (match[5] !== undefined) runs.push({ text: match[5], code: true })
    else runs.push({ text: `${match[6]} (${match[7]})` })
    last = pattern.lastIndex
  }
  if (last < text.length) runs.push({ text: text.slice(last) })
  return runs.filter(run => run.text)
}

const plainText = text => inlineRuns(text).map(run => run.text).join('')

function splitTableRow(line) {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  return row.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim())
}

const isTableSeparator = line => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)
const isTableLine = line => /^\s*\|.*\|\s*$/.test(line)

/**
 * Parses Markdown into blocks: headings, bullets, numbered items, tables, code and paragraphs.
 */
function parseBlocks(body) {
  const lines = body.split(/\r?\n/)
  const blocks = []
  let paragraph = []
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'para', text: paragraph.join(' ') })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*```/.test(line)) {
      flush()
      const code = []
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i])
      blocks.push({ type: 'code', text: code.join('\n') })
      continue
    }
    if (isTableLine(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flush()
      const rows = [splitTableRow(line)]
      i++
      while (i + 1 < lines.length && isTableLine(lines[i + 1])) rows.push(splitTableRow(lines[++i]))
      blocks.push({ type: 'table', rows })
      continue
    }
    const heading = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    const bullet = /^(\s*)[-*+•]\s+(.+)/.exec(line)
    const numbered = /^(\s*)(\d+)[.)]\s+(.+)/.exec(line)
    if (heading) { flush(); blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] }) }
    else if (bullet) { flush(); blocks.push({ type: 'bullet', depth: Math.min(3, Math.floor(bullet[1].length / 2)), text: bullet[2] }) }
    else if (numbered) { flush(); blocks.push({ type: 'number', depth: Math.min(3, Math.floor(numbered[1].length / 2)), n: numbered[2], text: numbered[3] }) }
    else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) flush()
    else if (!line.trim()) flush()
    else paragraph.push(line.trim())
  }
  flush()
  return blocks
}

// ── Word ────────────────────────────────────────────────────────────────

function wordRuns(text, { bold = false, size } = {}) {
  return inlineRuns(text).map(run => {
    const props = [
      run.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : '',
      bold || run.bold ? '<w:b/>' : '',
      run.italic ? '<w:i/>' : '',
      size ? `<w:sz w:val="${size}"/>` : ''
    ].join('')
    return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`
  }).join('')
}

function wordParagraph(inner, { style, indent = 0, hanging = 0, after } = {}) {
  const props = [
    style ? `<w:pStyle w:val="${style}"/>` : '',
    after !== undefined ? `<w:spacing w:after="${after}"/>` : '',
    indent ? `<w:ind w:left="${indent}"${hanging ? ` w:hanging="${hanging}"` : ''}/>` : ''
  ].join('')
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${inner}</w:p>`
}

function wordTable(rows) {
  const columns = Math.min(MAX_COLS, Math.max(...rows.map(row => row.length)))
  const width = Math.floor(9360 / columns) // 6.5" text width in twips
  const border = side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`
  const cells = (row, header) => Array.from({ length: columns }, (_, c) =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${header ? '<w:shd w:val="clear" w:color="auto" w:fill="DCE6F2"/>' : ''}</w:tcPr>` +
    wordParagraph(wordRuns(row[c] || '', { bold: header }), { after: 0 }) + '</w:tc>'
  ).join('')
  return '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('') +
    '</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
    `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>` +
    rows.map((row, r) => `<w:tr>${r === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells(row, r === 0)}</w:tr>`).join('') +
    '</w:tbl>' + wordParagraph('', { after: 0 })
}

const WORD_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>' +
  [1, 2, 3].map(level => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${level === 1 ? 280 : 200}" w:after="100"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[32, 27, 24][level - 1]}"/></w:rPr></w:style>`).join('') +
  '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>' +
  '</w:styles>'

/**
 * @param {string} title
 * @param {string} body Markdown: # headings, - bullets, 1. lists, | tables |, **bold**, paragraphs
 */
function buildDocx(title, body) {
  title = requireText(title, 'title', 200)
  body = requireText(body, 'body', MAX_BODY)
  let blocks = parseBlocks(body)
  // Answers often start with the same heading as the title
  if (blocks[0]?.type === 'heading' && plainText(blocks[0].text).toLowerCase() === title.toLowerCase()) blocks = blocks.slice(1)

  const xml = [wordParagraph(wordRuns(title), { style: 'Title' })]
  const html = [`<h1>${escapeXml(title)}</h1>`]
  const text = [title]
  const htmlInline = value => inlineRuns(value).map(run => {
    const t = escapeXml(run.text)
    return run.bold ? `<b>${t}</b>` : run.italic ? `<i>${t}</i>` : run.code ? `<code>${t}</code>` : t
  }).join('')

  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const level = Math.min(3, block.level)
        xml.push(wordParagraph(wordRuns(block.text), { style: `Heading${level}` }))
        html.push(`<h${level + 1}>${htmlInline(block.text)}</h${level + 1}>`)
        text.push('', plainText(block.text))
        break
      }
      case 'bullet':
      case 'number': {
        const marker = block.type === 'bullet' ? ['•', '◦', '▪', '▪'][block.depth] : `${block.n}.`
        xml.push(wordParagraph(`<w:r><w:t xml:space="preserve">${marker}\t</w:t></w:r>` + wordRuns(block.text),
          { indent: 360 * (block.depth + 1), hanging: 360, after: 60 }))
        html.push(`<p style="margin-left:${18 * (block.depth + 1)}px">${marker} ${htmlInline(block.text)}</p>`)
        text.push(`${'  '.repeat(block.depth)}${marker} ${plainText(block.text)}`)
        break
      }
      case 'table':
        xml.push(wordTable(block.rows))
        html.push('<table border="1" cellpadding="4" style="border-collapse:collapse">' + block.rows.map((row, r) =>
          '<tr>' + row.map(cell => r === 0 ? `<th>${htmlInline(cell)}</th>` : `<td>${htmlInline(cell)}</td>`).join('') + '</tr>').join('') + '</table>')
        text.push(...block.rows.map(row => row.map(plainText).join('\t')))
        break
      case 'code':
        for (const codeLine of (block.text || ' ').split('\n')) {
          xml.push(wordParagraph(`<w:r><w:t xml:space="preserve">${escapeXml(codeLine)}</w:t></w:r>`, { style: 'Code' }))
        }
        html.push(`<pre>${escapeXml(block.text)}</pre>`)
        text.push(block.text)
        break
      default:
        xml.push(wordParagraph(wordRuns(block.text)))
        html.push(`<p>${htmlInline(block.text)}</p>`)
        text.push(plainText(block.text))
    }
  }

  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/_rels/document.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    'word/styles.xml': strToU8(WORD_STYLES),
    'word/document.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      xml.join('') + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>')
  })
  return { name: safeFileName(title, '.docx'), bytes, html: html.join('\n'), text: text.join('\n'), type: DOCX_MIME, kind: 'docx' }
}

// ── Excel ───────────────────────────────────────────────────────────────

function parseCsvLine(line) {
  const cells = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (ch === ',') { cells.push(cell.trim()); cell = '' }
    else cell += ch
  }
  cells.push(cell.trim())
  return cells
}

/**
 * Turns text into sheets. Accepts Markdown tables, tab-separated or comma-separated rows.
 * A "## Name" line starts a new sheet; several Markdown tables become several sheets.
 */
function parseSheets(content) {
  const blocks = parseBlocks(content)
  // Markdown tables win: surrounding prose (which may contain commas) is ignored
  if (blocks.some(block => block.type === 'table')) {
    const sheets = []
    let pendingName = ''
    for (const block of blocks) {
      if (block.type === 'heading') pendingName = plainText(block.text)
      if (block.type !== 'table') continue
      sheets.push({ name: pendingName || `Sheet${sheets.length + 1}`, rows: block.rows.map(row => row.map(plainText)) })
      pendingName = ''
    }
    return sheets
  }

  // Otherwise tab- or comma-separated rows; "## Name" lines start a new sheet
  const sheets = []
  let current = null
  let pendingName = ''
  const lines = content.split(/\r?\n/)
  const delimiter = lines.some(line => line.includes('\t')) ? 'tab' : 'comma'
  for (const line of lines) {
    const heading = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) {
      pendingName = plainText(heading[1])
      current = null
      continue
    }
    if (!line.trim()) continue
    if (!current) {
      current = { name: pendingName || `Sheet${sheets.length + 1}`, rows: [] }
      pendingName = ''
      sheets.push(current)
    }
    current.rows.push(delimiter === 'tab' ? line.split('\t').map(cell => cell.trim()) : parseCsvLine(line))
  }
  return sheets.filter(sheet => sheet.rows.length)
}

function columnName(index) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** Plain numbers become numeric cells; codes with leading zeros, phone numbers etc. stay text. */
function numericValue(value) {
  const trimmed = value.trim()
  if (!/^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(trimmed)) return null
  if (/^-?0\d/.test(trimmed) || trimmed.replace(/[-,.]/g, '').length > 15) return null
  const number = Number(trimmed.replace(/,/g, ''))
  return Number.isFinite(number) ? number : null
}

function sheetXml(rows) {
  const columns = Math.min(MAX_COLS, Math.max(1, ...rows.map(row => row.length)))
  const widths = Array.from({ length: columns }, (_, c) =>
    Math.min(60, Math.max(8, ...rows.slice(0, 200).map(row => String(row[c] ?? '').length + 2))))
  const body = rows.map((row, r) => {
    const cells = row.slice(0, columns).map((value, c) => {
      const ref = columnName(c) + (r + 1)
      const raw = String(value ?? '')
      if (!raw) return ''
      const number = r > 0 ? numericValue(raw) : null
      // Text is stored as inline strings, so web data starting with "=" is never run as a formula
      return number !== null
        ? `<c r="${ref}"><v>${number}</v></c>`
        : `<c r="${ref}" t="inlineStr"${r === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(raw.slice(0, 32000))}</t></is></c>`
    }).join('')
    return `<row r="${r + 1}">${cells}</row>`
  }).join('')
  const frozen = rows.length > 1
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>'
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    frozen + '<cols>' + widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>' +
    `<sheetData>${body}</sheetData></worksheet>`
}

const XLSX_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F2"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

function sheetName(name, used) {
  let base = String(name || 'Sheet').replace(/[\[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet'
  let candidate = base
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = base.slice(0, 31 - String(n).length - 1) + ' ' + n
  used.add(candidate.toLowerCase())
  return candidate
}

/**
 * @param {string} title
 * @param {string} content Markdown table(s), tab- or comma-separated rows; "## Name" starts a sheet
 */
function buildXlsx(title, content) {
  title = requireText(title, 'title', 200)
  content = requireText(content, 'table', MAX_BODY)
  const sheets = parseSheets(content)
  if (!sheets.length) throw new Error('No table rows found. Supply a Markdown table or tab-separated rows with a header row.')
  const totalRows = sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0)
  if (totalRows > MAX_ROWS) throw new Error(`Spreadsheets are limited to ${MAX_ROWS} rows.`)

  const used = new Set()
  sheets.forEach(sheet => { sheet.name = sheetName(sheet.name, used) })
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
      sheets.map((sheet, i) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(XLSX_STYLES)
  }
  sheets.forEach((sheet, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet.rows)) })

  // Tab-separated text / HTML table for pasting into Sheets or Excel Online
  const text = sheets.map(sheet => sheet.rows.map(row => row.join('\t')).join('\n')).join('\n\n')
  const html = sheets.map(sheet => '<table>' + sheet.rows.map((row, r) =>
    '<tr>' + row.map(cell => r === 0 ? `<th>${escapeXml(cell)}</th>` : `<td>${escapeXml(cell)}</td>`).join('') + '</tr>').join('') + '</table>').join('<br>')
  return {
    name: safeFileName(title, '.xlsx'),
    bytes: zipSync(files),
    html,
    text,
    type: XLSX_MIME,
    kind: 'xlsx',
    summary: sheets.map(sheet => `${sheet.name}: ${sheet.rows.length} rows`).join(', ')
  }
}

/** True when the text holds at least one Markdown table (used to offer Excel export). */
function hasTable(text) {
  return typeof text === 'string' && parseBlocks(text).some(block => block.type === 'table')
}

// ── Saving ──────────────────────────────────────────────────────────────

// Only files saved by this module (this session) may be opened through the renderer bridge
const generatedPaths = new Set()
const isGeneratedFile = filePath => typeof filePath === 'string' && generatedPaths.has(path.resolve(filePath))

let recordDownload = null
/** DownloadManager registers here so generated files show up under History → Downloads. */
function setDownloadRecorder(fn) {
  recordDownload = typeof fn === 'function' ? fn : null
}

function uniquePath(dir, fileName) {
  const ext = path.extname(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length)
  let candidate = path.join(dir, fileName)
  for (let n = 1; fs.existsSync(candidate); n++) candidate = path.join(dir, `${stem} (${n})${ext}`)
  return candidate
}

/**
 * Writes a generated document to the user's Downloads folder without overwriting.
 * @returns {Promise<{ fileName: string, savePath: string, size: number }>}
 */
async function saveToDownloads(document) {
  if (!document?.bytes || !document.name) throw new Error('Nothing to save: prepare a document first.')
  const dir = app.getPath('downloads')
  await fs.promises.mkdir(dir, { recursive: true })
  const savePath = uniquePath(dir, document.name)
  await fs.promises.writeFile(savePath, document.bytes, { flag: 'wx' })
  generatedPaths.add(path.resolve(savePath))
  const result = { fileName: path.basename(savePath), savePath, size: document.bytes.length }
  try { recordDownload?.(result) } catch (err) { console.error('Failed to record generated file:', err) }
  return result
}

module.exports = {
  DOCX_MIME,
  XLSX_MIME,
  buildDocx,
  buildXlsx,
  hasTable,
  isGeneratedFile,
  parseSheets,
  saveToDownloads,
  setDownloadRecorder
}
