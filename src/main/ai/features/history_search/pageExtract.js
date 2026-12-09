/**
 * Script run in an isolated world of a tab after it loads: returns the page's
 * description and readable text for the history index. Pages with a visible
 * password field are skipped.
 */

// Separate from the page's own JavaScript, so page scripts can't change what is read
const PAGE_CAPTURE_WORLD_ID = 1207
const MAX_CAPTURE_CHARS = 12000

const PAGE_EXTRACT_SCRIPT = `(() => {
  const visible = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return { skip: 'password' }

  const meta = sel => ((document.querySelector(sel) || {}).content || '').trim()
  const description = meta('meta[name="description"]') || meta('meta[property="og:description"]') || meta('meta[name="twitter:description"]')

  let root = null
  let best = 0
  for (const el of document.querySelectorAll('article, main, [role="main"]')) {
    const length = (el.innerText || '').length
    if (length > best) { best = length; root = el }
  }
  if (!root || best < 400) root = document.body
  if (!root) return { description, text: '' }

  let text = root.innerText || ''
  // Drop navigation, banners and footers when they sit inside the chosen root
  for (const el of root.querySelectorAll('nav, aside, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"]')) {
    const part = (el.innerText || '').trim()
    if (part && part.length < text.length / 2) text = text.replace(part, ' ')
  }
  if (root === document.body) {
    for (const el of document.querySelectorAll('body > header, body > div > header')) {
      const part = (el.innerText || '').trim()
      if (part && part.length < text.length / 3) text = text.replace(part, ' ')
    }
  }

  const lines = []
  for (const raw of text.replace(/\\u00a0/g, ' ').split('\\n')) {
    const line = raw.replace(/[ \\t]+/g, ' ').trim()
    if (line.length < 2 || line === lines[lines.length - 1]) continue
    lines.push(line)
  }
  return {
    description: description.slice(0, 600),
    text: lines.join('\\n').slice(0, ${MAX_CAPTURE_CHARS})
  }
})()`

module.exports = { PAGE_EXTRACT_SCRIPT, PAGE_CAPTURE_WORLD_ID, MAX_CAPTURE_CHARS }
