/**
 * Shared by the main process and the history index worker: how history records
 * map to index documents, and which pages never have their text remembered.
 */

const TRACKING_PARAM = /^(utm_[a-z_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi|ref_src)$/i

/** One document per page: the hash and tracking parameters don't make a different page. */
function pageKey(url) {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    u.hash = ''
    for (const name of [...u.searchParams.keys()]) {
      if (TRACKING_PARAM.test(name)) u.searchParams.delete(name)
    }
    return 'u:' + u.toString()
  } catch (_) {
    return null
  }
}

function downloadKey(id) {
  return 'd:' + String(id)
}

// Mail, sign-in and payment pages: the visit is listed in history, but the page text is never stored
const SENSITIVE_HOSTS = [
  /(^|\.)mail\.google\.com$/,
  /(^|\.)accounts\.google\.com$/,
  /(^|\.)outlook\.(live|office|office365)\.com$/,
  /(^|\.)mail\.yahoo\.com$/,
  /(^|\.)mail\.proton\.me$/,
  /(^|\.)login\.microsoftonline\.com$/,
  /(^|\.)paypal\.com$/,
  /^(login|signin|auth|sso|accounts?|secure|checkout|pay|billing)\./
]
const SENSITIVE_PATH = /\/(log-?in|sign-?in|sign-?up|auth|oauth2?|password|checkout|payment|billing|account\/security|wallet)(\/|$|\?)/i

function isSensitivePage(url) {
  try {
    const u = new URL(url)
    const host = u.hostname.toLowerCase()
    if (SENSITIVE_HOSTS.some(re => re.test(host))) return true
    return SENSITIVE_PATH.test(u.pathname)
  } catch (_) {
    return true
  }
}

module.exports = { pageKey, downloadKey, isSensitivePage }
