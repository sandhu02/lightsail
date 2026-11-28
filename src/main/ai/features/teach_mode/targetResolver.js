/**
 * Maps a plan step's recorded target (selectors / text) to the element index
 * the DOM snapshot builder assigned (data-autonav-index), so the agent gets a precise hint.
 */

/**
 * @param {Electron.WebContents} webContents
 * @param {Object} target - { selectors?, text?, ariaLabel?, placeholder? }
 * @returns {Promise<number|null>}
 */
async function resolveTargetIndex(webContents, target) {
  if (!webContents || webContents.isDestroyed() || !target) return null
  const payload = JSON.stringify({
    selectors: target.selectors || [],
    text: target.text || '',
    ariaLabel: target.ariaLabel || '',
    placeholder: target.placeholder || ''
  })

  const script = `(() => {
    const t = ${payload};
    const indexOf = (el) => {
      if (!el) return null;
      const own = el.closest('[data-autonav-index]') || el.querySelector('[data-autonav-index]');
      if (!own) return null;
      const n = Number(own.getAttribute('data-autonav-index'));
      return Number.isFinite(n) ? n : null;
    };
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();

    for (const sel of t.selectors) {
      const m = /^([a-z0-9*]+):has-text\\("(.*)"\\)$/i.exec(sel);
      try {
        let matches;
        if (m) {
          const want = norm(m[2]);
          matches = [...document.querySelectorAll(m[1])].filter(el => norm(el.innerText) === want);
        } else {
          matches = [...document.querySelectorAll(sel)];
        }
        matches = matches.filter(visible);
        if (matches.length === 1) {
          const idx = indexOf(matches[0]);
          if (idx !== null) return idx;
        }
      } catch (_) {}
    }

    // Fallback: unique indexed element whose text / label / placeholder matches
    const wants = [t.ariaLabel, t.placeholder, t.text].map(norm).filter(Boolean);
    if (!wants.length) return null;
    const indexed = [...document.querySelectorAll('[data-autonav-index]')];
    for (const want of wants) {
      const hits = indexed.filter(el => [el.innerText, el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.value]
        .map(norm).some(v => v && v === want));
      if (hits.length === 1) return Number(hits[0].getAttribute('data-autonav-index'));
    }
    return null;
  })()`

  try {
    const result = await webContents.executeJavaScript(script)
    return Number.isFinite(result) ? result : null
  } catch (_) {
    return null
  }
}

module.exports = { resolveTargetIndex }
