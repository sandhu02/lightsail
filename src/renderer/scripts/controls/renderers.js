import {
  getProviderOptions,
  hasSavedKey,
  getVoiceProviderOptions,
  hasSavedVoiceKey,
  modelControlHtml
} from './aiConfig.js'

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

export function renderTeachCard(state) {
  const teachState = state.teach || {}
  const providerOptions = getProviderOptions(teachState)
    .map(provider => `<option value="${provider.id}" ${teachState.provider === provider.id ? 'selected' : ''}>${provider.label}</option>`)
    .join('')
  const keyConfigured = hasSavedKey(teachState, teachState.provider)

  return cardTemplate(
    'Teach Mode',
    'Model that turns your recordings and narration into saved tasks, and then runs those tasks. Uploaded videos are always analyzed with Gemini.',
    `
      ${rowTemplate(
        'Provider',
        'OpenAI transcribes your narration, then reads it with the screenshots. Gemini listens to the audio directly.',
        `
          <select id="teach-provider-select">
            ${providerOptions}
          </select>
        `
      )}
      ${rowTemplate(
        'Model',
        'GPT-6 Luna gives the best balance of accuracy and cost. Larger models plan better but cost more per run.',
        `
          <div class="ai-input-group" id="teach-model-control">
            ${modelControlHtml('teach-model-input', teachState, teachState.provider, teachState.model)}
          </div>
        `
      )}
      ${rowTemplate(
        'API key',
        'Shared with the other settings for the same provider. Leave empty to keep the saved key.',
        `
          <div class="ai-input-group">
            <input id="teach-api-key-input" type="password" value="" placeholder="Paste a new API key" />
          </div>
        `
      )}
      ${rowTemplate(
        'Current key status',
        'Teach Mode needs a key for the selected provider.',
        `<span class="chip" id="teach-key-status-chip" data-status="${keyConfigured ? 'configured' : 'missing'}">${keyConfigured ? 'Configured' : 'Not set'}</span>`
      )}
      <div class="row">
        <div class="meta">
          <span class="label">Apply Teach Mode configuration</span>
          <span class="hint">Applies to the next recording analysis and the next task run.</span>
        </div>
        <div class="actions">
          <button class="btn primary" type="button" id="teach-settings-save-btn">Save Teach Mode</button>
        </div>
      </div>
      <p id="teach-settings-status" class="inline-status" data-tone="${teachState.statusTone || 'info'}" ${teachState.statusMessage ? '' : 'hidden'}>${escapeHtml(teachState.statusMessage || '')}</p>
    `
  )
}

export function renderVoiceCard(state) {
  const voiceState = state.voice || {}
  const providerOptions = getVoiceProviderOptions(voiceState)
    .map(provider => `<option value="${provider.id}" ${voiceState.provider === provider.id ? 'selected' : ''}>${provider.label}</option>`)
    .join('')

  const keyConfigured = hasSavedVoiceKey(voiceState, voiceState.provider)

  return cardTemplate(
    'Voice Transcription Settings',
    'Configure a separate, independent provider and API key for speech-to-text voice input. Operates independently of Auto-Navigation and Ask AI.',
    `
      ${rowTemplate(
        'Speech Provider',
        'Choose which speech recognition provider to use for voice input (Gemini or OpenAI).',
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
          <div class="ai-input-group" id="voice-model-control">
            ${modelControlHtml('voice-model-input', voiceState, voiceState.provider, voiceState.model)}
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
  help: () => cardTemplate(
    'Help',
    'Get support resources and browser information.',
    `
      ${rowTemplate('Help Center', 'Browse guides, fixes, and FAQs.', '<button class="btn subtle" type="button">Open</button>')}
      ${rowTemplate('Keyboard Shortcuts', 'See all productivity shortcuts.', '<button class="btn subtle" type="button">View</button>')}
      ${rowTemplate('About LightSail', 'Version 0.1.0', '<span class="chip">Up to date</span>')}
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
        'Used for searches typed in the address bar and on the Home page.',
        `
          <select id="search-engine-select">
            ${(window.lightSailSearch?.engines || [{ id: 'google', label: 'Google' }])
              .map(engine => `<option value="${engine.id}" ${state.search.engine === engine.id ? 'selected' : ''}>${engine.label}</option>`)
              .join('')}
          </select>
        `
      )}
    `
  ),

  ai: state => {
    const providerOptions = getProviderOptions(state.ai)
      .map(provider => `<option value="${provider.id}" ${state.ai.provider === provider.id ? 'selected' : ''}>${provider.label}</option>`)
      .join('')

    const keyConfigured = hasSavedKey(state.ai, state.ai.provider)

    const generalAiCard = cardTemplate(
      'Auto-Navigation & Assistant Model',
      'Configure the provider, model, and API key used by Auto-Navigation. (The Custom provider queries your chat server, set in src/config/url.js).',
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
          'Model used by Ask AI and Auto-Navigation.',
          `
            <div class="ai-input-group" id="ai-model-control">
              ${modelControlHtml('ai-model-input', state.ai, state.ai.provider, state.ai.model)}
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

    const teachCard = renderTeachCard(state)
    const voiceCard = renderVoiceCard(state)

    return `${generalAiCard}\n${teachCard}\n${voiceCard}`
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