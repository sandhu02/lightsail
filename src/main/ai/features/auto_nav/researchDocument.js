const { zipSync, strToU8 } = require('fflate')

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function escapeXml(text) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function createDocument(title, body) {
  if (typeof title !== 'string' || !title.trim() || typeof body !== 'string' || !body.trim()) {
    throw new Error('A document needs a title and body.')
  }
  if (body.length > 100000 || title.length > 200) throw new Error('Document exceeds the size limit.')
  const lines = [{ kind: 'h1', text: title.trim() }]
  for (const line of body.split(/\r?\n/)) {
    const heading = /^(#{1,3})\s+(.+)/.exec(line)
    if (heading) lines.push({ kind: 'h2', text: heading[2] })
    else if (/^[-*]\s+/.test(line)) lines.push({ kind: 'p', text: '• ' + line.slice(2) })
    else if (line.trim()) lines.push({ kind: 'p', text: line })
  }
  const html = lines.map(({ kind, text }) => '<' + kind + '>' + escapeXml(text) + '</' + kind + '>').join('\n')
  const paragraphs = lines.map(({ kind, text }) => {
    const size = { h1: 36, h2: 28, p: 22 }[kind]
    return '<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:rPr>' +
      (kind === 'p' ? '' : '<w:b/>') + '<w:sz w:val="' + size + '"/></w:rPr><w:t xml:space="preserve">' +
      escapeXml(text) + '</w:t></w:r></w:p>'
  }).join('')
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paragraphs + '<w:sectPr/></w:body></w:document>')
  })
  const name = title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) + '.docx'
  return { name, bytes, html, text: lines.map(line => line.text).join('\n'), type: DOCX_MIME }
}

// Runs inside the target frame with a single run-generated attachment.
function fillFileInput(file) {
  if (!(this instanceof HTMLInputElement) || this.type !== 'file' || this.disabled) throw Error('Choose a file upload input.')
  const transfer = new DataTransfer()
  const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0))
  transfer.items.add(new File([bytes], file.name, { type: file.type }))
  this.files = transfer.files
  this.dispatchEvent(new Event('input', { bubbles: true }))
  this.dispatchEvent(new Event('change', { bubbles: true }))
  return file.name
}

async function attachDocument(wc, index, document) {
  if (!Number.isInteger(index)) throw Error('Choose the current upload control index.')
  const target = 'document.querySelector(' + JSON.stringify('[data-autonav-index="' + index + '"]') + ')'
  const inputType = await wc.executeJavaScript(target + '?.type')
  const file = { name: document.name, type: document.type, base64: Buffer.from(document.bytes).toString('base64') }
  if (inputType === 'file') {
    await wc.executeJavaScript('(' + fillFileInput + ').call(' + target + ',' + JSON.stringify(file) + ')')
    return
  }

  // Gmail and Drive can create the input only after the attachment button is clicked.
  const debug = wc.debugger
  if (debug.isAttached()) throw Error('Select an indexed file input or close the attached debugger.')
  debug.attach('1.3')
  let timer, onMessage
  try {
    await debug.sendCommand('Page.enable')
    await debug.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true })
    const chooser = new Promise((resolve, reject) => {
      onMessage = (_, method, params) => { if (method === 'Page.fileChooserOpened') resolve(params) }
      debug.on('message', onMessage)
      timer = setTimeout(() => reject(Error('No upload chooser appeared. Inspect the current upload controls.')), 5000)
    })
    const [{ backendNodeId }] = await Promise.all([chooser, wc.executeJavaScript(target + '.click()', true)])
    const { object } = await debug.sendCommand('DOM.resolveNode', { backendNodeId })
    try {
      const result = await debug.sendCommand('Runtime.callFunctionOn', {
        objectId: object.objectId, functionDeclaration: fillFileInput.toString(), arguments: [{ value: file }]
      })
      if (result.exceptionDetails) throw Error('The page rejected the attachment.')
    } finally {
      await debug.sendCommand('Runtime.releaseObject', { objectId: object.objectId })
    }
  } finally {
    clearTimeout(timer)
    if (onMessage) debug.off('message', onMessage)
    if (debug.isAttached()) debug.detach()
  }
}

module.exports = { createDocument, attachDocument }
