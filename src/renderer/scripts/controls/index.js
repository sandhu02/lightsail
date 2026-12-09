import { CONTROLS_SECTIONS, controlsState } from './config.js'
import { sectionRenderers } from './renderers.js'
import { bindAiSettingsSection, bindTeachSettingsSection, bindVoiceSettingsSection, hydrateAiSettingsState } from './aiSettingsController.js'

const navEl = document.getElementById('controls-nav')
const contentEl = document.getElementById('controls-content')

let activeSectionId = CONTROLS_SECTIONS[0].id

// 18px line icons per section (stroke = currentColor)
const svg = (body) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
const NAV_ICONS = {
  help: svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17.2v.1"/>'),
  appearance: svg('<path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.2-1-1.6-1-2.7 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
  startup: svg('<path d="M5 19c2-6 6-11 14-14-1 8-6 12-12 14"/><path d="M9 15l-2-2"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  ai: svg('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/>'),
  'Developer Tools': svg('<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>')
}

function renderNav() {
  navEl.innerHTML = CONTROLS_SECTIONS.map(section => `
    <button
      class="nav-item ${section.id === activeSectionId ? 'active' : ''}"
      data-section-id="${section.id}"
      type="button"
      ${section.id === activeSectionId ? 'aria-current="page"' : ''}
    >
      ${NAV_ICONS[section.id] || ''}
      <span>${section.title}</span>
    </button>
  `).join('')
}

// Theme picker (Appearance) — writes lightSail-theme; every open page re-themes via the storage event
contentEl.addEventListener('click', (event) => {
  const choice = event.target.closest('[data-theme-choice]')
  if (!choice) return
  const value = choice.dataset.themeChoice
  window.lightSailTheme?.set(value)
  controlsState.appearance.theme = value
  contentEl.querySelectorAll('[data-theme-choice]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === value))
  })
})

function renderContent() {
  const section = CONTROLS_SECTIONS.find(item => item.id === activeSectionId)
  const renderSection = sectionRenderers[activeSectionId]
  if (!section || !renderSection) {
    contentEl.innerHTML = '<article class="setting-card"><p>Section unavailable.</p></article>'
    return
  }

  contentEl.innerHTML = renderSection(controlsState)
  if (activeSectionId === 'ai') {
    bindAiSettingsSection(controlsState)
    bindTeachSettingsSection(controlsState)
    bindVoiceSettingsSection(controlsState)
  }
}

function onNavClick(event) {
  const target = event.target.closest('[data-section-id]')
  if (!target) return
  activeSectionId = target.dataset.sectionId
  renderNav()
  renderContent()
}

navEl.addEventListener('click', onNavClick)
// Wallpaper cards (Appearance) — Custom opens the file picker, the rest apply immediately
contentEl.addEventListener('click', (event) => {
  const wallpaperCard = event.target.closest('[data-wallpaper]')
  if (!wallpaperCard) return
  const value = wallpaperCard.dataset.wallpaper
  if (value === 'custom') {
    document.getElementById('custom-wallpaper-input')?.click()
    return
  }
  localStorage.setItem('lightSail-wallpaper', value)
  controlsState.appearance.wallpaper = value
  if (window.ghostMode?.syncWallpaper) window.ghostMode.syncWallpaper(value)
  renderContent()
})

contentEl.addEventListener('change', (event) => {
  if (event.target.id === 'custom-wallpaper-input') {
    const file = event.target.files[0];
    if (file) {
      if (file.path) {
        // Electron provides the absolute file path, so we can use file:/// protocol
        const fileUrl = 'file:///' + file.path.replace(/\\/g, '/');
        localStorage.setItem('lightSail-wallpaper', fileUrl);
        controlsState.appearance.wallpaper = fileUrl;
        if (window.ghostMode?.syncWallpaper) window.ghostMode.syncWallpaper(fileUrl);
        renderContent();
      } else {
        // Fallback for non-electron environments
        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            localStorage.setItem('lightSail-wallpaper', e.target.result);
            controlsState.appearance.wallpaper = e.target.result;
            if (window.ghostMode?.syncWallpaper) window.ghostMode.syncWallpaper(e.target.result);
            renderContent();
          } catch(err) {
            alert('Image too large to save to local storage.');
          }
        };
        reader.readAsDataURL(file);
      }
    } else {
      renderContent();
    }
  }
})

// Default search engine — saved in localStorage; the shell and Home read it on every search
contentEl.addEventListener('change', (event) => {
  if (event.target.id !== 'search-engine-select') return
  if (window.lightSailSearch?.set(event.target.value)) {
    controlsState.search.engine = event.target.value
  }
})

async function init() {
  await hydrateAiSettingsState(controlsState)

  renderNav()
  renderContent()
}

init()
