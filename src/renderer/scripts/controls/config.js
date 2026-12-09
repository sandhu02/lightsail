export const CONTROLS_SECTIONS = [
  { id: 'appearance', title: 'Wallpaper & Appearance' },
  { id: 'startup', title: 'On Startup' },
  { id: 'search', title: 'Default Search Engine' },
  { id: 'ai', title: 'AI Settings' },
  { id: 'Developer Tools', title: 'Developer Tools' },
  { id: 'help', title: 'Help' }
]

export const controlsState = {
  appearance: {
    theme: (localStorage.getItem('lightSail-theme') || 'system'),
    wallpaper: localStorage.getItem('lightSail-wallpaper') || 'none'
  },
  startup: {
    mode: 'continue'
  },
  search: {
    engine: window.lightSailSearch?.get() || 'google'
  },
  ai: {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    providers: [],
    keyStatus: {},
    statusMessage: '',
    statusTone: 'info',
    isSaving: false
  },
  voice: {
    provider: 'gemini',
    model: 'gemini-3.5-transcribe',
    providers: [],
    keyStatus: {},
    statusMessage: '',
    statusTone: 'info',
    isSaving: false
  },
  teach: {
    provider: 'openai',
    model: 'gpt-6-luna',
    providers: [],
    keyStatus: {},
    statusMessage: '',
    statusTone: 'info',
    isSaving: false
  },
  developerTools: {
      isDevToolsOpen: false
  }
}
