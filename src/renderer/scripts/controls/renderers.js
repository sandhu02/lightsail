import {
  getModelOptions,
  getProviderOptions,
  hasSavedKey,
  getVoiceModelOptions,
  getVoiceProviderOptions,
  hasSavedVoiceKey
} from './aiConfig.js'
import { formatTimestamp } from '../../../utils/formatTimestamp.js'

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const BUILT_IN_WALLPAPERS = [
  { value: 'home_wallpaper_1.jpg', label: 'Wheat' },
  { value: 'home_wallpaper_2.jpg', label: 'Jet' },
  { value: 'home_wallpaper_3.jpg', label: 'Bliss' }
]

function isCustomWallpaper(value) {
  return typeof value === 'string' && (value.startsWith('file://') || value.startsWith('data:'))
}

// Wallpaper picker: None · built-ins · Custom — each card previews its image.
function wallpaperCards(current) {
  const selected = current || 'none'
  const custom = isCustomWallpaper(selected)
  const img = src => `<img class="wallpaper-thumb" src="${escapeHtml(src)}" alt="" draggable="false" />`
  const card = ({ value, label, preview = '', variant = '', isSelected }) => `
    <button type="button" class="wallpaper-card ${variant}" data-wallpaper="${value}" aria-pressed="${isSelected}" title="${label}">
      ${preview}
      <span class="wallpaper-check" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="m3.5 8.5 3 3 6-7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </span>
      <span class="wallpaper-name">${label}</span>
    </button>`

  const addIcon = `<span class="wallpaper-add" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>`

  return `
    <div class="wallpaper-grid" role="group" aria-label="Wallpaper">
      ${card({ value: 'none', label: 'None', variant: 'is-none', isSelected: selected === 'none' })}
      ${BUILT_IN_WALLPAPERS.map(wp => card({
        value: wp.value,
        label: wp.label,
        preview: img('../../../assets/images/' + wp.value),
        variant: 'has-image',
        isSelected: selected === wp.value
      })).join('')}
      ${card({
        value: 'custom',
        label: custom ? 'Custom · Change' : 'Custom',
        preview: custom ? img(selected) : addIcon,
        variant: custom ? 'has-image' : 'is-empty',
        isSelected: custom
      })}
    </div>`
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
}

function rowTemplate(label, hint, right) {
  return `
    <div class="row">
      <div class="meta">
        <span class="label">${label}</span>
        <span class="hint">${hint}</span>
      </div>
      ${right}
    </div>
  `
}

function cardTemplate(title, subtitle, body) {
  return `
    <article class="setting-card">
      <h2 class="setting-title">${title}</h2>
      <p class="setting-subtitle">${subtitle}</p>
      ${body}
    </article>
  `
}

export function renderVoiceCard(state) {
  const voiceState = state.voice || {}
  const providerOptions = getVoiceProviderOptions(voiceState)
    .map(provider => `<option value="${provider.id}" ${voiceState.provider === provider.id ? 'selected' : ''}>${provider.label}</option>`)
    .join('')

  const modelOptions = getVoiceModelOptions(voiceState, voiceState.provider)
    .map(model => `<option value="${model}"></option>`)
    .join('')

  const keyConfigured = hasSavedVoiceKey(voiceState, voiceState.provider)

  return cardTemplate(
    'Voice Transcription Settings',
    'Configure a separate, independent provider and API key for speech-to-text voice input. Operates independently of Auto-Navigation and Ask AI.',
    `
      ${rowTemplate(
        'Speech Provider',
        'Choose which speech recognition provider to use for voice input (Gemini or OpenAI Whisper).',
        `
          <select id="voice-provider-select">
            ${providerOptions}
          </select>
        `
      )}
      ${rowTemplate(
        'Model',
        'Transcription model used to transcribe spoken speech into text.',
        `
          <div class="ai-input-group">
            <input id="voice-model-input" type="text" value="${escapeHtml(voiceState.model)}" placeholder="Model name" list="voice-model-suggestions" />
            <datalist id="voice-model-suggestions">${modelOptions}</datalist>
          </div>
        `
      )}
      ${rowTemplate(
        'Voice API key',
        'Dedicated API key for voice transcription. Stored securely and independent of Auto-Navigation.',
        `
          <div class="ai-input-group">
            <input id="voice-api-key-input" type="password" value="" placeholder="Paste a dedicated voice API key" />
          </div>
        `
      )}
      ${rowTemplate(
        'Current voice key status',
        'Status of the dedicated key for voice transcription.',
        `<span class="chip" id="voice-key-status-chip" data-status="${keyConfigured ? 'configured' : 'missing'}">${keyConfigured ? 'Configured' : 'Not set'}</span>`
      )}
      <div class="row">
        <div class="meta">
          <span class="label">Apply voice configuration</span>
          <span class="hint">Save voice provider and model, then optionally replace or clear the dedicated voice key.</span>
        </div>
        <div class="actions">
          <button class="btn subtle" type="button" id="voice-settings-clear-key-btn" ${keyConfigured ? '' : 'disabled'}>Clear voice key</button>
          <button class="btn primary" type="button" id="voice-settings-save-btn">Save Voice</button>
        </div>
      </div>
      <p id="voice-settings-status" class="inline-status" data-tone="${voiceState.statusTone || 'info'}" ${voiceState.statusMessage ? '' : 'hidden'}>${voiceState.statusMessage || ''}</p>
    `
  )
}

export const sectionRenderers = {
  history: state => {
    const items = state.history
      .map(item => `
        <div class="list-item">
          <div class="meta">
            <span class="label">${escapeHtml(item.title || item.url)}</span>
            <span class="hint">${escapeHtml(item.url)}</span>
          </div>
          <span class="hint">${escapeHtml(formatTimestamp(item.timestamp))}</span>
        </div>
      `)
      .join('')

    return cardTemplate(
      'History',
      'Review recently visited pages and clear history.',
      `
        ${items ? `<div class="stack">${items}</div>` : '<div class="empty-note">No browsing history yet.</div>'}
        <div class="row">
          <div class="meta">
            <span class="label">Want to clear history?</span>
            <span class="hint">Clear History will delete all browsing history.</span>
          </div>
          <button id="clear-history-button" class="btn subtle" type="button">Clear History</button>
        </div>
      `
    )
  },

  downloads: state => {
    const activeItems = state.activeDownloads
      .map(item => {
        const progress = item.totalBytes > 0 ? (item.receivedBytes / item.totalBytes) * 100 : 0
        const progressText = item.totalBytes > 0 ? `${Math.round(progress)}%` : 'Downloading...'
        const sizeText = item.totalBytes > 0 ? `${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}` : formatBytes(item.receivedBytes)

        let actionButton = ''
        if (item.state === 'downloading') {
          actionButton = `<button class="btn subtle download-pause-button" data-download-id="${item.id}" type="button">Pause</button>`
        } else if (item.state === 'paused') {
          actionButton = `<button class="btn subtle download-resume-button" data-download-id="${item.id}" type="button">Resume</button>`
        }

        return `
          <div class="list-item">
            <div class="meta">
              <span class="label">${escapeHtml(item.fileName)}</span>
              <span class="hint">${sizeText} • ${escapeHtml(item.state)}</span>
            </div>
            <div class="download-progress">
              <div class="progress-bar">
                <div class="progress-fill" style="width: ${progress}%;"></div>
              </div>
              <span class="hint progress-text">${progressText}</span>
              ${actionButton}
              <button class="btn subtle download-cancel-button" data-download-id="${item.id}" type="button">Cancel</button>
            </div>
          </div>
        `
      })
      .join('')

    const completedItems = state.downloads
      .map(item => `
        <div class="list-item">
          <div class="meta">
            <span class="label">${escapeHtml(item.file)}</span>
            <span class="hint">${escapeHtml(item.size)} • ${escapeHtml(item.status)}</span>
          </div>
          <button class="btn subtle download-show-button" data-save-path="${escapeHtml(item.savePath)}" type="button">Show</button>
        </div>
      `)
      .join('')

    return cardTemplate(
      'Downloads',
      'Manage recent files and default download behavior.',
      `
        ${activeItems ? `<div class="stack">${activeItems}</div>` : ''}
        ${completedItems ? `<div class="stack">${completedItems}</div>` : ''}
        ${!activeItems && !completedItems ? '<div class="empty-note">No downloads yet.</div>' : ''}
        ${rowTemplate('Default download location', 'Choose where files are stored.', '<button class="btn subtle" type="button">Change Folder</button>')}
        ${rowTemplate('Delete download history', 'Deleting download history will remove all records of downloaded files.', '<button id="clear-downloads-button" class="btn subtle" type="button">Delete</button>')}
      `
    )
  },

  help: () => cardTemplate(
    'Help',
    'Get support resources and browser information.',
    `
      ${rowTemplate('Help Center', 'Browse guides, fixes, and FAQs.', '<button class="btn subtle" type="button">Open</button>')}
      ${rowTemplate('Keyboard Shortcuts', 'See all productivity shortcuts.', '<button class="btn subtle" type="button">View</button>')}
      ${rowTemplate('About LightSail', 'Version 0.1.0 (UI preview)', '<span class="chip">Up to date</span>')}
    `
  ),

  appearance: state => cardTemplate(
    'Wallpaper & Appearance',
    'Personalize the browser with your preferred look.',
    `
      ${rowTemplate(
        'Theme',
        'Applies to every tab instantly. System follows your OS setting.',
        `
          <div class="segmented" role="group" aria-label="Theme">
            ${['system', 'light', 'dark'].map(value => `
              <button type="button" data-theme-choice="${value}" aria-pressed="${state.appearance.theme === value}">${value[0].toUpperCase() + value.slice(1)}</button>
            `).join('')}
          </div>
        `
      )}
      <div class="row">
        <div class="meta">
          <span class="label">Wallpaper</span>
          <span class="hint">Set the Home screen background. None keeps the clean solid look.</span>
          ${wallpaperCards(state.appearance.wallpaper)}
          <input type="file" id="custom-wallpaper-input" accept="image/*" hidden />
        </div>
      </div>
    `
  ),

  startup: state => cardTemplate(
    'On Startup',
    'Choose what LightSail opens when launched.',
    `
      ${rowTemplate(
        'Startup behavior',
        'Restore previous session or open selected pages.',
        `
          <select id="startup-mode-select">
            <option value="continue" ${state.startup.mode === 'continue' ? 'selected' : ''}>Continue where you left off</option>
            <option value="new" ${state.startup.mode === 'new' ? 'selected' : ''}>Open new tab page</option>
            <option value="custom" ${state.startup.mode === 'custom' ? 'selected' : ''}>Open a specific page set</option>
          </select>
        `
      )}
    `
  ),

  search: state => cardTemplate(
    'Default Search Engine',
    'Select which engine powers address bar searches.',
    `
      ${rowTemplate(
        'Search engine',
        'You can add more providers later.',
        `
          <select id="search-engine-select">
            <option ${state.search.engine === 'Google' ? 'selected' : ''}>Google</option>
            <option ${state.search.engine === 'Bing' ? 'selected' : ''}>Bing</option>
            <option ${state.search.engine === 'DuckDuckGo' ? 'selected' : ''}>DuckDuckGo</option>
          </select>
        `
      )}
    `
  ),

  bookmarks: state => {
    const items = state.bookmarks
      .map(item => `
        <div class="list-item">
          <div class="meta">
            <span class="label">${escapeHtml(item.title)}</span>
            <span class="hint">${escapeHtml(item.url)}</span>
          </div>
          <button class="btn subtle" type="button">Open</button>
        </div>
      `)
      .join('')

    return cardTemplate(
      'Bookmarks',
      'Access and organize your saved sites.',
      `
        <div class="stack">${items}</div>
        ${rowTemplate('Add bookmark', 'Save a new page manually.', '<button class="btn primary" type="button">Add Bookmark</button>')}
      `
    )
  },

  ai: state => {
    const providerOptions = getProviderOptions(state.ai)
      .map(provider => `<option value="${provider.id}" ${state.ai.provider === provider.id ? 'selected' : ''}>${provider.label}</option>`)
      .join('')

    const modelOptions = getModelOptions(state.ai, state.ai.provider)
      .map(model => `<option value="${model}"></option>`)
      .join('')

    const keyConfigured = hasSavedKey(state.ai, state.ai.provider)

    const generalAiCard = cardTemplate(
      'Auto-Navigation & Assistant Model',
      'Configure the provider, model, and API key used by Auto-Navigation. (Ask AI queries your backend server on port 8000).',
      `
        ${rowTemplate(
          'Provider',
          'Select which LLM provider Auto-Navigation should use.',
          `
            <select id="ai-provider-select">
              ${providerOptions}
            </select>
          `
        )}
        ${rowTemplate(
          'Model',
          'Choose a suggested model or type a compatible custom id.',
          `
            <div class="ai-input-group">
              <input id="ai-model-input" type="text" value="${escapeHtml(state.ai.model)}" placeholder="Model name" list="ai-model-suggestions" />
              <datalist id="ai-model-suggestions">${modelOptions}</datalist>
            </div>
          `
        )}
        ${rowTemplate(
          'API key',
          'Stored securely on this device and used for Ask AI and Auto-Navigation.',
          `
            <div class="ai-input-group">
              <input id="ai-api-key-input" type="password" value="" placeholder="Paste a new API key" />
            </div>
          `
        )}
        ${rowTemplate(
          'Current key status',
          'A configured key is required before Ask AI or Auto-Navigation can respond.',
          `<span class="chip" id="ai-key-status-chip" data-status="${keyConfigured ? 'configured' : 'missing'}">${keyConfigured ? 'Configured' : 'Not set'}</span>`
        )}
        <div class="row">
          <div class="meta">
            <span class="label">Apply configuration</span>
            <span class="hint">Save provider and model, then optionally replace or clear the current provider key.</span>
          </div>
          <div class="actions">
            <button class="btn subtle" type="button" id="ai-settings-clear-key-btn" ${keyConfigured ? '' : 'disabled'}>Clear key</button>
            <button class="btn primary" type="button" id="ai-settings-save-btn">Save</button>
          </div>
        </div>
        <p id="ai-settings-status" class="inline-status" data-tone="${state.ai.statusTone}" ${state.ai.statusMessage ? '' : 'hidden'}>${state.ai.statusMessage}</p>
      `
    )

    const voiceCard = renderVoiceCard(state)

    return `${generalAiCard}\n${voiceCard}`
  },

  developerTools: (state, ipcRenderer) => {
    return cardTemplate(
      'Developer Tools',
      'Toggle DevTools for debugging and development purposes.',
      `
        ${rowTemplate(
          'DevTools status',
          'Open DevTools to inspect and debug the browser.',
          `<span class="chip" id="devtools-status-chip" data-status="${state.developerTools.isDevToolsOpen ? 'configured' : 'missing'}">${state.developerTools.isDevToolsOpen ? 'Open' : 'Closed'}</span>`
        )}
        <div class="row">
          <div class="meta">
            <span class="label">Toggle DevTools</span>
            <span class="hint">Use this to open or close DevTools windows.</span>
          </div>
          <button class="btn primary" type="button" id="toggle-devtools-btn">${state.developerTools.isDevToolsOpen ? 'Close DevTools' : 'Open DevTools'}</button>
        </div>
      `
    );
  },

  'Developer Tools': (state, ipcRenderer) => {
    return sectionRenderers.developerTools(state, ipcRenderer)
  }
}