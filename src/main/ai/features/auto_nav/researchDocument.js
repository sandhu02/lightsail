const { buildDocx } = require('../documents/officeDocuments')

// Word packages are built by the shared Office document module (also used by Ask AI)
const createDocument = buildDocx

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
