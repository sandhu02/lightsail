// Bookmarks screen: vertical list of saved pages with filter, edit and remove.

const listEl = document.getElementById('bookmark-list')
const filterInput = document.getElementById('bookmark-filter')
const countEl = document.getElementById('bookmark-count')
const dialog = document.getElementById('bookmark-dialog')
const form = document.getElementById('bookmark-form')
const dialogTitle = document.getElementById('bookmark-dialog-title')
const nameInput = document.getElementById('bookmark-name')
const urlInput = document.getElementById('bookmark-url')
const errorEl = document.getElementById('bookmark-error')

let bookmarkItems = []
let editingId = null

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = text
  return node
}

const ICON_EDIT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg>'
const ICON_REMOVE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>'

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch (_) { return url }
}

function mountIcon(container, bookmark) {
  const fallback = () => window.lightSailTheme?.mountSiteIcon(container, { url: bookmark.url, label: bookmark.title, size: 20 })
  if (!bookmark.favicon) { fallback(); return }
  const img = document.createElement('img')
  img.className = 'site-icon'
  img.alt = ''
  img.width = img.height = 20
  img.addEventListener('error', () => { img.remove(); fallback() }, { once: true })
  img.src = bookmark.favicon
  container.appendChild(img)
}

function render() {
  const filter = filterInput.value.trim().toLowerCase()
  const items = filter
    ? bookmarkItems.filter(b => `${b.title} ${b.url}`.toLowerCase().includes(filter))
    : bookmarkItems
  listEl.innerHTML = ''
  countEl.textContent = bookmarkItems.length ? `${items.length} of ${bookmarkItems.length}` : ''

  if (!items.length) {
    listEl.appendChild(el('div', 'empty-note', bookmarkItems.length
      ? 'No bookmarks match that filter.'
      : 'No bookmarks yet. Open a page and click the ☆ in the address bar.'))
    return
  }

  for (const bookmark of items) {
    const row = el('div', 'bookmark-row')
    row.setAttribute('role', 'listitem')

    const icon = el('span', 'row-icon')
    mountIcon(icon, bookmark)

    const main = el('button', 'row-main')
    main.type = 'button'
    main.title = bookmark.url
    main.append(el('span', 'row-title', bookmark.title || hostOf(bookmark.url)), el('span', 'row-sub', bookmark.url))
    main.addEventListener('click', () => window.open(bookmark.url, '_blank'))

    const actions = el('span', 'row-actions')
    const edit = el('button', 'icon-btn')
    edit.type = 'button'
    edit.title = 'Edit'
    edit.setAttribute('aria-label', `Edit ${bookmark.title}`)
    edit.innerHTML = ICON_EDIT
    edit.addEventListener('click', () => openDialog(bookmark))
    const remove = el('button', 'icon-btn row-delete')
    remove.type = 'button'
    remove.title = 'Remove bookmark'
    remove.setAttribute('aria-label', `Remove ${bookmark.title}`)
    remove.innerHTML = ICON_REMOVE
    remove.addEventListener('click', async () => {
      const res = await window.bookmarks.remove(bookmark.id)
      if (res?.items) setBookmarks(res.items)
    })
    actions.append(edit, remove)

    row.append(icon, main, actions)
    listEl.appendChild(row)
  }
}

function setBookmarks(items) {
  bookmarkItems = Array.isArray(items) ? items : []
  render()
}

function openDialog(bookmark = null) {
  editingId = bookmark?.id || null
  dialogTitle.textContent = bookmark ? 'Edit bookmark' : 'Add bookmark'
  nameInput.value = bookmark?.title || ''
  urlInput.value = bookmark?.url || ''
  errorEl.hidden = true
  dialog.showModal()
  ;(bookmark ? nameInput : urlInput).focus()
}

document.getElementById('add-btn').addEventListener('click', () => openDialog())
document.getElementById('bookmark-cancel').addEventListener('click', () => dialog.close())

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  let raw = urlInput.value.trim()
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`
  let url
  try {
    url = new URL(raw)
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') throw new Error('bad host')
  } catch (_) {
    errorEl.textContent = 'Enter a valid web address, like example.com'
    errorEl.hidden = false
    urlInput.focus()
    return
  }
  const title = nameInput.value.trim() || url.hostname.replace(/^www\./, '')
  const res = editingId
    ? await window.bookmarks.update(editingId, { title, url: url.href })
    : await window.bookmarks.add({ url: url.href, title })
  if (res && res.ok === false) {
    errorEl.textContent = res.error || 'Could not save the bookmark.'
    errorEl.hidden = false
    return
  }
  if (res?.items) setBookmarks(res.items)
  dialog.close()
})

filterInput.addEventListener('input', render)

if (window.bookmarks) {
  window.bookmarks.onChanged(setBookmarks)
  window.bookmarks.list().then(res => setBookmarks(res?.items)).catch(() => setBookmarks([]))
} else {
  setBookmarks([])
}
