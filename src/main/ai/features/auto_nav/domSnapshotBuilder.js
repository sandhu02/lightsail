/**
 * DOM Inspection Engine for Auto-Navigation Agent.
 * Executes JavaScript in the active tab to extract interactive elements
 * and inject visual index badges.
 *
 * Elements come from two sources:
 *  - native controls (links, buttons, inputs, ARIA widgets, editor surfaces);
 *  - "script-clickable" elements that page JavaScript makes clickable (a <tr> or <div> with a
 *    click handler). These carry no semantic markup, so they are recognised by the outermost
 *    cursor:pointer box, :hover cursor rules, onclick handlers, React/Vue click props and, when
 *    the DevTools protocol is available, the element's own click listeners. A click handler on a
 *    table or list (event delegation) marks its rows. They only fill slots left by native controls.
 *
 * A popup over the page (a modal, "What's new" box, newsletter overlay) is reported with its close
 * control; elements hidden under it are marked so the agent closes it first. Values of password and
 * one-time-code fields are never included.
 */

const { PAGE_HELPERS } = require('./pageChecks')

const MAX_ELEMENTS = 110
const SCAN_LIMIT = 15000 // elements inspected for script-clickable signals

const NATIVE_SELECTOR = 'a, button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="option"], [role="switch"], [role="treeitem"], [role="combobox"], [role="textbox"], [role="searchbox"], [role="row"], tr[tabindex], tr.zA, [role="gridcell"], [role="grid"], [role="document"], .kix-page-paginated, .waffle-grid-container, canvas, iframe, [contenteditable], [contenteditable="true"]'
// Single controls: a clickable element nested inside one of these is the same control.
const ATOMIC_SELECTOR = 'a, button, select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="option"], [role="switch"], [role="row"], tr[tabindex], tr.zA, [contenteditable]'

/**
 * Removes all injected autonav markers and data attributes from the page.
 *
 * @param {Electron.WebContents} webContents
 * @returns {Promise<void>}
 */
async function cleanupMarkers(webContents) {
  if (!webContents || webContents.isDestroyed()) return
  try {
    await webContents.executeJavaScript(`(() => {
      document.querySelectorAll('[data-autonav-marker]').forEach(el => el.remove());
      document.querySelectorAll('[data-autonav-index]').forEach(el => { el.removeAttribute('data-autonav-index'); el.removeAttribute('data-autonav-clickable'); });
    })()`)
  } catch (err) {
    // Ignore errors if tab was navigated or destroyed
  }
}

/**
 * Runs the snapshot script through the DevTools protocol so the console helper getEventListeners()
 * can see listeners added with addEventListener. Falls back to executeJavaScript (same main world,
 * without listener detection) when the protocol is unavailable.
 */
async function evaluateSnapshot(webContents, script) {
  const debug = webContents.debugger
  let attachedHere = false
  try {
    if (!debug.isAttached()) {
      debug.attach('1.3')
      attachedHere = true
    }
    const { result, exceptionDetails } = await debug.sendCommand('Runtime.evaluate', {
      expression: script,
      includeCommandLineAPI: true,
      returnByValue: true
    })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text)
    return result.value
  } catch (_) {
    return webContents.executeJavaScript(script)
  } finally {
    if (attachedHere && debug.isAttached()) debug.detach()
  }
}

/**
 * Executes JS in the target webContents and returns a structured DOM snapshot.
 *
 * @param {Electron.WebContents} webContents - The active tab's webContents
 * @returns {Promise<import('./autoNavTypes').DOMSnapshot>}
 */
async function buildDOMSnapshot(webContents) {
  if (!webContents || webContents.isDestroyed()) {
    throw new Error('Target WebContents is not available or destroyed')
  }

  const snapshotScript = `(() => {
    ${PAGE_HELPERS}

    // 1. Clean up any existing markers
    document.querySelectorAll('[data-autonav-marker]').forEach(el => el.remove());
    document.querySelectorAll('[data-autonav-index]').forEach(el => { el.removeAttribute('data-autonav-index'); el.removeAttribute('data-autonav-clickable'); });

    const NATIVE = ${JSON.stringify(NATIVE_SELECTOR)};
    const ATOMIC = ${JSON.stringify(ATOMIC_SELECTOR)};
    const native = new Set(document.querySelectorAll(NATIVE));
    const norm = s => String(s || '').replace(/\\s+/g, ' ').trim();

    // 2. Script-clickable elements
    // getEventListeners is a DevTools console helper: defined only when evaluated through the protocol.
    const listenersOf = typeof getEventListeners === 'function' ? getEventListeners : null;
    const CLICK_TYPES = ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup'];
    const HANDLER_PROPS = ['onClick', 'onMouseDown', 'onMouseUp', 'onPointerDown', 'onPointerUp', 'onMousedown', 'onMouseup', 'onPointerdown', 'onPointerup'];
    const hasClickHandler = el => {
      if (el.onclick || el.onmousedown || el.onmouseup || el.onpointerdown || el.onpointerup) return true;
      for (const key of Object.keys(el)) {
        // React stores an element's props on it; Vue 3 stores its event invokers in _vei.
        if (key.startsWith('__reactProps$') || key.startsWith('__reactEventHandlers$') || key === '_vei') {
          const props = el[key];
          if (props && HANDLER_PROPS.some(name => typeof props[name] === 'function')) return true;
        }
      }
      if (listenersOf) {
        try {
          const map = listenersOf(el);
          if (CLICK_TYPES.some(type => map[type] && map[type].length)) return true;
        } catch (e) {}
      }
      return false;
    };

    // Rules such as "tr:hover { cursor: pointer }": the element before :hover is the clickable one.
    const hoverHits = new Set();
    const hoverSelectors = [];
    const readRules = (rules, depth) => {
      if (!rules || depth > 4) return;
      for (const rule of Array.from(rules)) {
        if (hoverSelectors.length >= 200) return;
        const text = rule.selectorText;
        if (text && rule.style && rule.style.cursor === 'pointer' && text.includes(':hover') && !text.includes('&')) {
          for (const part of text.split(',')) {
            const at = part.indexOf(':hover');
            const base = at > 0 ? part.slice(0, at).trim() : '';
            if (base && base !== '*') hoverSelectors.push(base);
          }
        } else if (!text && rule.cssRules) {
          readRules(rule.cssRules, depth + 1); // @media, @supports, @layer
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try { readRules(sheet.cssRules, 0); } catch (e) {} // cross-origin sheets cannot be read
    }
    for (const sel of hoverSelectors) {
      try { document.querySelectorAll(sel).forEach(el => { if (hoverHits.size < 3000) hoverHits.add(el); }); } catch (e) {}
    }

    const cursors = new Map();
    const cursorOf = el => {
      if (!el || el.nodeType !== 1) return '';
      let c = cursors.get(el);
      if (c === undefined) { c = getComputedStyle(el).cursor; cursors.set(el, c); }
      return c;
    };

    const DELEGATE = 'table, tbody, ul, ol, [role="list"], [role="listbox"], [role="table"], [role="rowgroup"]';
    const ROWS = ':scope > tr, :scope > tbody > tr, :scope > li, :scope > [role="listitem"]';
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'BR', 'HR', 'OPTION', 'OPTGROUP', 'LINK', 'META']);
    const candidates = [];
    const nodes = document.body ? document.body.getElementsByTagName('*') : [];
    const scanCount = Math.min(nodes.length, ${SCAN_LIMIT});
    for (let i = 0; i < scanCount; i++) {
      const el = nodes[i];
      if (native.has(el) || SKIP_TAGS.has(el.tagName)) continue;
      if (el instanceof SVGElement && el.tagName.toLowerCase() !== 'svg') continue;
      const pointerRoot = cursorOf(el) === 'pointer' && cursorOf(el.parentElement) !== 'pointer';
      if (pointerRoot || hoverHits.has(el) || el.hasAttribute('data-href') || el.hasAttribute('data-url') || (el.hasAttribute('tabindex') && el.tabIndex >= 0)) {
        candidates.push(el);
      } else if (hasClickHandler(el)) {
        if (el.matches(DELEGATE)) {
          // A handler on a table or list usually serves its rows (event delegation).
          Array.from(el.querySelectorAll(ROWS)).slice(0, 100).forEach(row => candidates.push(row));
        } else {
          candidates.push(el);
        }
      }
    }

    const extras = new Set();
    const viewportArea = window.innerWidth * window.innerHeight;
    const sameBox = (a, b) => Math.abs(a.left - b.left) < 4 && Math.abs(a.top - b.top) < 4 && Math.abs(a.width - b.width) < 8 && Math.abs(a.height - b.height) < 8;
    for (const el of candidates) {
      if (extras.has(el) || native.has(el)) continue;
      const parent = el.parentElement;
      if (parent && parent.closest(ATOMIC)) continue; // part of a control that is already listed
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4 || rect.width * rect.height > viewportArea * 0.4) continue;
      const inner = el.querySelectorAll(ATOMIC);
      if (inner.length > 3) continue; // a container of controls rather than a control
      if (inner.length === 1 && norm(inner[0].innerText) === norm(el.innerText)) continue; // wraps one listed control
      let up = parent, duplicate = false;
      for (let depth = 0; up && depth < 6; depth++, up = up.parentElement) {
        if (extras.has(up)) { duplicate = sameBox(up.getBoundingClientRect(), rect); break; }
      }
      if (!duplicate) extras.add(el);
    }

    const allMatches = Array.from(new Set([...native, ...extras]))
      .sort((a, b) => a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

    // 3. Visibility
    const visibleElements = [];

    for (const el of allMatches) {
      if (el.hasAttribute('data-autonav-marker') || el.closest('[data-autonav-marker]')) {
        continue;
      }

      // Check visibility
      const rect = el.getBoundingClientRect();
      if (el.matches('input[type="file"]')) {
        visibleElements.push({ el, rect, upload: true });
        continue;
      }
      if (rect.width <= 0 || rect.height <= 0) {
        continue;
      }

      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        continue;
      }

      if (el.getAttribute('aria-hidden') === 'true') {
        continue;
      }

      visibleElements.push({ el, rect, extra: extras.has(el) });
    }

    // 4. Popups: the layer covering the most in-view elements, and its close control
    const inView = rect => rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
    const coverCounts = new Map();
    for (const item of visibleElements) {
      if (item.upload || !inView(item.rect)) continue;
      item.cover = coverOf(item.el);
      if (item.cover) coverCounts.set(item.cover, (coverCounts.get(item.cover) || 0) + 1);
    }
    const popupRoot = Array.from(coverCounts).sort((a, b) => b[1] - a[1]).map(entry => entry[0])[0] || null;
    const popupBox = popupRoot ? popupBoxOf(popupRoot) : null;
    const popupClose = popupRoot ? closeControlOf(popupBox) || closeControlOf(popupRoot) : null;
    if (popupClose && !visibleElements.some(item => item.el === popupClose)) {
      visibleElements.push({ el: popupClose, rect: popupClose.getBoundingClientRect(), extra: !native.has(popupClose) });
    }
    const inPopup = el => Boolean(popupRoot && (popupRoot.contains(el) || (popupBox && popupBox.contains(el))));

    const totalVisible = visibleElements.length;
    const priority = ({ el, rect, upload, cover }) => {
      if (upload || el.closest('[role="dialog"], [aria-modal="true"]') || inPopup(el)) return 0;
      if (cover) return 2; // hidden under a popup
      return inView(rect) ? 1 : 2;
    };
    // Native controls keep their slots; script-clickable elements fill what is left in each tier.
    const rank = item => priority(item) * 2 + (item.extra ? 1 : 0);
    const kept = new Set(visibleElements.slice().sort((a, b) => rank(a) - rank(b)).slice(0, ${MAX_ELEMENTS}));
    const capped = visibleElements.filter(item => kept.has(item)).sort((a, b) => priority(a) - priority(b));
    const isTruncated = totalVisible > ${MAX_ELEMENTS};

    const elementsData = [];

    // Create marker container fragment
    const markerFragment = document.createDocumentFragment();

    capped.forEach((item, index) => {
      const { el, rect } = item;
      el.setAttribute('data-autonav-index', String(index));
      if (item.extra) el.setAttribute('data-autonav-clickable', 'true');

      // Inject visual marker badge
      const marker = document.createElement('div');
      marker.setAttribute('data-autonav-marker', 'true');
      marker.textContent = String(index);
      Object.assign(marker.style, {
        position: 'absolute',
        top: Math.max(0, rect.top + window.scrollY) + 'px',
        left: Math.max(0, rect.left + window.scrollX) + 'px',
        zIndex: '2147483647',
        backgroundColor: 'rgba(59, 130, 246, 0.92)',
        color: '#ffffff',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '11px',
        fontWeight: '700',
        lineHeight: '1.2',
        padding: '2px 5px',
        borderRadius: '3px',
        border: '1px solid rgba(255, 255, 255, 0.8)',
        boxShadow: '0 2px 5px rgba(0, 0, 0, 0.4)',
        pointerEvents: 'none',
        userSelect: 'none'
      });
      if (!item.upload) markerFragment.appendChild(marker);

      const tag = el.tagName.toLowerCase();
      const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
      // Passwords and one-time codes: only whether the user has filled them, never the value
      const secret = secretKindOf(el);
      const value = secret ? (el.value ? '(filled by the user)' : '')
        : el.type !== 'password' && el.type !== 'file' && el.value !== undefined ? String(el.value).slice(0, 60) : '';

      elementsData.push({
        index,
        tag,
        role: el.getAttribute('role') || '',
        text,
        placeholder: el.getAttribute('placeholder') || '',
        value,
        href: (el.getAttribute('href') || '').slice(0, 500),
        type: el.getAttribute('type') || '',
        ariaLabel: (el.getAttribute('aria-label') || el.getAttribute('title') || (el.matches('.kix-page-paginated, .waffle-grid-container') ? 'Document editor surface' : '') ||
          (el === popupClose ? 'Close popup' : '') ||
          (item.extra && !text && el.querySelector('img[alt]') ? el.querySelector('img[alt]').alt : '')).slice(0, 180),
        disabled: Boolean(el.disabled),
        clickable: Boolean(item.extra),
        secret: secret || '',
        covered: Boolean(item.cover),
        visible: true,
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      });
    });

    if (document.body) {
      document.body.appendChild(markerFragment);
    }

    const bodyText = document.body ? (document.body.innerText || '').slice(0, 8000) : '';
    const closeIndex = popupClose ? capped.findIndex(item => item.el === popupClose) : -1;

    return {
      url: window.location.href || '',
      title: document.title || '',
      elements: elementsData,
      popup: popupRoot ? {
        text: norm(popupBox.innerText).slice(0, 120),
        closeIndex: closeIndex >= 0 ? closeIndex : null,
        covered: capped.filter(item => item.cover).length
      } : null,
      truncated: isTruncated,
      pageText: bodyText,
      scrollInfo: {
        scrollX: Math.round(window.scrollX || window.pageXOffset || 0),
        scrollY: Math.round(window.scrollY || window.pageYOffset || 0),
        scrollHeight: Math.round(document.documentElement.scrollHeight || (document.body ? document.body.scrollHeight : 0)),
        viewportHeight: Math.round(window.innerHeight || 0),
        viewportWidth: Math.round(window.innerWidth || 0)
      }
    };
  })()`

  return evaluateSnapshot(webContents, snapshotScript)
}

/**
 * Converts a DOMSnapshot object into compact, readable text for LLM consumption.
 *
 * @param {import('./autoNavTypes').DOMSnapshot} snapshot
 * @returns {string}
 */
function snapshotToText(snapshot) {
  if (!snapshot) return 'No snapshot available.'

  const lines = []
  lines.push(`Page: "${snapshot.title || 'Untitled'}" | URL: ${snapshot.url || 'about:blank'}`)
  const scroll = snapshot.scrollInfo || { scrollY: 0, scrollHeight: 0, viewportHeight: 0 }
  lines.push(`Scroll: ${scroll.scrollY}/${scroll.scrollHeight} (viewport ${scroll.viewportHeight}px)`)
  const popup = snapshot.popup
  if (popup) {
    lines.push(`POPUP OPEN: "${popup.text || 'an overlay'}" covers the page` +
      (popup.closeIndex !== null ? `; close it with [${popup.closeIndex}]` : '; close or dismiss it') +
      '. Elements marked (behind popup) are hidden under it: close the popup before working with them.')
  }
  if (/^https:\/\/docs\.google\.com\/spreadsheets\//.test(snapshot.url || '')) {
    lines.push('GOOGLE SHEETS: the cell grid is a canvas; cell values are NOT listed here. To put data in cells call write_cells (cell "A1", rows as tab-separated lines, header first). type_text only works for the file title and dialog fields; it cannot fill cells. Only write_cells\' verified result proves the data is in the sheet.')
  }
  lines.push('')
  lines.push('Interactive elements:')

  if (!snapshot.elements || snapshot.elements.length === 0) {
    lines.push('(No visible interactive elements found on the page)')
  } else {
    for (const el of snapshot.elements) {
      let desc = `[${el.index}] <${el.tag}>`
      if (el.role) desc += ` role="${el.role}"`
      if (el.clickable) desc += ' clickable'
      if (el.type) desc += ` type="${el.type}"`
      if (el.placeholder) desc += ` placeholder="${el.placeholder}"`
      if (el.value) desc += ` value="${el.value}"`
      if (el.href) desc += ` href="${el.href}"`
      if (el.ariaLabel) desc += ` aria-label="${el.ariaLabel}"`
      if (el.text) desc += ` "${el.text}"`
      if (el.disabled) desc += ` [disabled]`
      if (el.secret) desc += el.secret === 'code' ? ' (verification code: the user enters it)' : ' (password: the user enters it)'
      if (el.covered) desc += ' (behind popup)'
      lines.push(desc)
    }
  }

  if (snapshot.truncated) {
    lines.push(`(Note: Interactive elements list truncated to first ${MAX_ELEMENTS} items)`)
  }

  lines.push('')
  lines.push('Visible text (first 4000 chars):')
  const bodyText = (snapshot.pageText || '').slice(0, 4000).trim()
  lines.push(bodyText || '(No visible text)')

  return lines.join('\n')
}

module.exports = {
  buildDOMSnapshot,
  snapshotToText,
  cleanupMarkers
}
