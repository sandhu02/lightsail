# LightSail — AI-Powered Browser

## Project Overview

LightSail is an **Electron-based AI browser** built as a Final Year Project (FYP). It wraps a multi-tab Chromium browser with AI-powered features: Ask AI (page Q&A), Auto Navigate (autonomous agent), and Voice Input (speech-to-text via Gemini).

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Electron 41 (Chromium + Node.js) |
| Frontend | Vanilla HTML / CSS / JavaScript |
| Fonts | DM Sans (Google Fonts) |
| State | electron-store (settings), keytar (API keys, saved task passwords) |
| Local embeddings | @huggingface/transformers (ONNX Runtime) in an Electron utility process |
| AI Providers | Gemini (default), OpenAI, Custom |
| Voice STT | Gemini 1.5 Flash multimodal (audio → text) |

---

## Project Structure

```
lightSail/
├── src/
│   ├── main/                      # Node.js main process
│   │   ├── main.js                # Entry: creates BrowserWindow, grants mic permission
│   │   ├── ipcHandlers.js         # All IPC channel registrations
│   │   ├── TabsManager.js         # Multi-tab BrowserView management
│   │   ├── DownloadManager.js     # File download tracking
│   │   ├── HistoryManager.js      # Persistent visit/search history (electron-store history.json)
│   │   ├── BookmarkManager.js     # Bookmarks (electron-store bookmarks.json)
│   │   ├── menus/applicationMenu.js
│   │   └── ai/
│   │       ├── settings/
│   │       │   ├── aiCatalog.js        # Provider definitions + model lists
│   │       │   ├── aiSettingsStore.js  # electron-store wrapper
│   │       │   ├── aiSecretsStore.js   # keytar wrapper for API keys
│   │       │   └── aiSettingsService.js
│   │       ├── providers/
│   │       │   ├── geminiProvider.js   # Gemini generateContent + tools
│   │       │   ├── openaiProvider.js   # OpenAI: Responses API for tools/structured output, transcription
│   │       │   └── customChatProvider.js
│   │       └── features/
│   │           ├── ask_ai/             # Page Q&A feature
│   │           ├── auto_nav/           # Autonomous navigation agent
│   │           └── history_search/     # Smart History: planner/answers + local RAG index (utility process)
│   ├── preload/
│   │   ├── preload.js             # contextBridge: tabs, ai, auth, agent, electronAPI
│   │   └── viewPreload.js         # Injected into BrowserView tabs
│   ├── renderer/                  # UI (Chromium renderer process)
│   │   ├── index.html             # Main shell: sidebar, toolbar, panels
│   │   ├── components/
│   │   │   ├── HomeScreen.html    # New-tab page: Google search + wallpaper
│   │   │   ├── ControlsScreen.html
│   │   │   └── ProfileScreen.html
│   │   ├── scripts/
│   │   │   ├── index.js           # Main UI logic: tabs, panels, toolbar, voice wiring
│   │   │   ├── homeScreen.js      # Home tab: search, wallpaper, voice wiring
│   │   │   ├── voiceInput.js      # Reusable VoiceInputManager (MediaRecorder → Gemini)
│   │   │   └── profileScreen.js
│   │   ├── styles/
│   │   │   ├── main.css           # Global design system (glassmorphism dark theme)
│   │   │   ├── home.css           # Home screen styles
│   │   │   ├── auto_nav.css       # Ask AI Auto Navigate mode styles
│   │   │   ├── controls.css
│   │   │   └── profile.css
│   │   └── ai/features/
│   │       ├── ask_ai/askAiClient.js
│   │       └── auto_nav/autoNavClient.js
│   └── config/url.js              # AUTH_SERVER_URL/AUTH_URL (Google sign-in), CHAT_SERVER_URL/QUERY_URL (Custom chat)
├── assets/images/                 # Wallpapers, logo
├── package.json
└── CLAUDE.md
```

---

## IPC Channels

All IPC is registered in `src/main/ipcHandlers.js` and bridged through `src/preload/preload.js`.

### `window.tabs`
| Channel | Type | Description |
|---|---|---|
| `tab:create` | send | Create new tab (optional URL) |
| `tab:close` | send | Close tab by ID |
| `tab:switch` | send | Switch active tab |
| `tab:navigate` | send | Navigate tab to URL |
| `tab:back/forward/reload` | send | Navigation controls |
| `layout:update` | send | Push sidebar/toolbar dimensions to BrowserView |
| `tab:created/closed/switched/title/favicon/url/loading` | on | Tab state and per-tab load changes. Switch events include the current loading state |

### `window.ai`
| Channel | Type | Description |
|---|---|---|
| `ai:ask` | invoke | Ask AI about current page |
| `ai:settings:get` | invoke | Get provider/model/key status |
| `ai:settings:update` | invoke | Change provider or model |
| `ai:key:set` | invoke | Store API key via keytar |
| `ai:key:clear` | invoke | Remove stored API key |
| `ai:teach-settings:update` | invoke | Teach Mode `{ provider: openai|gemini, model }`; `ai:settings:get` returns it under `teach` |
| `ai:document:save` | invoke | `{ format, title, content }` with format `docx` or `xlsx` → Word/Excel file in Downloads (shell only) |
| `ai:document:open` / `ai:document:show` | invoke | Open / reveal a file LightSail generated this session (other paths rejected) |

### `window.agent`
| Channel | Type | Description |
|---|---|---|
| `agent:start` | invoke | Start autonomous navigation with a prompt |
| `agent:stop` | send | Stop running agent |
| `agent:step` | on | Stream agent step updates |
| `agent:status` | on | Stream status (idle/running/done) |

### `window.electronAPI`
| Channel | Type | Description |
|---|---|---|
| `voice:transcribe` | invoke | Send audio bytes → Gemini 1.5 Flash → transcript |
| `download:indicator` | on | Toolbar Downloads ring `{ active, count, receivedBytes, totalBytes, progress (0–1, null = size unknown), paused, finished }`, sent on every progress tick. Download events go to shells + internal pages (`broadcastToInternal`) |
| `downloads:status` | invoke | Same shape, for the initial ring state (`getDownloadStatus()`) |

### `window.auth`
| Channel | Type | Description |
|---|---|---|
| `auth:start` | send | Open OAuth popup window |
| `auth:success` / `auth:error` | on | Auth result callbacks |

### History + Bookmarks
All handlers live in `registerHistoryAndBookmarkHandlers()` and reject non-`file://` senders. Internal pages get `window.lightSailHistory` + `window.bookmarks` from `viewPreload.js`; the shell gets `window.bookmarks` (list/toggleActive/onChanged) from `preload.js`.

| Channel | Type | Description |
|---|---|---|
| `history:list` / `history:delete` / `history:clear` | invoke | Visits + searches (`type: visit|search`, search entries carry `query`/`engine`) |
| `history:smart-search` | invoke | Natural-language question → `{ answer, results, sources, detail, usedAi, notice, filter }` (`ai/features/history_search/`) |
| `history:index-status` / `history:index-settings` | invoke | Local page index stats `{ available, capturePageContent, pages, withContent, embedded, pending, model }` / set `{ capturePageContent }` (off deletes saved page text) |
| `history:changed` | on | Debounced "history updated" ping |
| `bookmarks:list/add/remove/update` | invoke | Bookmark CRUD |
| `bookmarks:toggle-active` | invoke | Toolbar star: bookmark / un-bookmark the sender window's active tab |
| `bookmarks:changed` | on | Full list after every change |

- History is recorded in `TabsManager` on `did-navigate` / `did-navigate-in-page`; ghost tabs and `file://` pages are never recorded.
- Smart search: the LLM only sees the question when planning a filter (types, keywords, local date range, `topic`, `detail: brief|detailed`); scoping and ranking are local; the answer step gets at most 40 records plus retrieved page passages (6 brief / 16 detailed) and cites pages as `[n]`. Uses the main provider if it's Gemini/OpenAI with a key, else any saved Gemini/OpenAI key, else a local rule-based parser.
- **Local RAG index** (`history_search/historyIndex.js` → utility process `historyIndexWorker.js`): one document per page (key = URL without hash/tracking params), search or download. Head = title + URL words; chunks = meta description + readable text (≤ 8,000 chars, ~900-char passages, 3,000 pages max). Embeddings come from `Xenova/all-MiniLM-L6-v2` (q8, 384-dim, via `@huggingface/transformers`), downloaded once to `userData/models` (or read from `assets/models`) and stored as int8 in `userData/history-index/pages-XX.json` (16 shards, debounced atomic writes). Retrieval = cosine + BM25 hybrid. With no model (offline), the keyword half still works.
- Page text is read by `TabsManager._capturePageText` 1.5 s after `did-finish-load` / 2.5 s after SPA navigation, in an isolated world (`pageExtract.js`). Skipped: Ghost tabs, internal pages, search-result pages, sign-in/mail/payment URLs (`pageKeys.isSensitivePage`), pages with a visible password field, and everything when "Remember page text" is off. The index follows history via `HistoryManager.onChange` (deletes prune docs); `history:clear` clears it.

### `window.teach` / `window.workflows` (Teach Mode)
Exposed by `viewPreload.js` on internal (`file://`) pages only; the shell gets `window.teach` (getState/finish/cancel/onState) and `window.workflowEvents` from `preload.js`. All handlers are in `registerTeachModeHandlers()` in `ipcHandlers.js` and reject non-`file://` senders.

| Channel | Type | Description |
|---|---|---|
| `teach:start` / `finish` / `cancel` | invoke | Start recording the sender's tab / stop and analyze / discard |
| `teach:get-state`, `teach:state` | invoke / on | `{ state: idle\|recording\|analyzing, actionCount, startedAt, isThisTab, inThisWindow, notice? }` |
| `teach:audio-flush`, `teach:audio-ready` | shell ⇄ main | Finalize both selected sources for the owning session before analysis |
| `teach:upload` | invoke | Native file dialog → video → Gemini Files API → draft |
| `teach:get-draft`, `teach:draft` | invoke / on | Current draft `{ draftId, phase, workflow?, reason?, error?, thumbnail? }` |
| `teach:draft:save/discard/retry/teach-again` | invoke | Review-dialog actions |
| `workflows:list/get/update/delete` | invoke | Saved tasks CRUD (delete also removes the task's keychain passwords) |
| `workflows:forget-sign-in` | invoke | `{ id, origin }` → delete a saved sign-in (keychain password + `signIns` entry) |
| `workflows:run` / `workflows:stop` | invoke | Run a task (new tab, AI-guided replay) / stop it |
| `workflows:changed`, `workflow:run-started/finished` | on | List + run notifications |
| `teach:recorder-hello`, `teach:event`, `teach:arm/disarm` | recorder | Tab recorder ⇄ main (sender id + sessionId validated) |

---

## Teach Mode

Plan: `Teach_mode_implementation_plan.md`. Code: `src/main/ai/features/teach_mode/`, `TasksScreen.html`, `tasksScreen.js`, `teachModeBar.js`.

- **Recording.** Start Teach on Home. DOM events and JPEG snapshots follow the active tab in the recording window. Switching into a Ghost tab ends the recording.
- **Audio.** The shell recording bar has independent Microphone and Device audio toggles, initially off. `teachAudio.js` records a separate WebM/Opus clip for each enabled interval. The Windows device source uses Electron loopback. The display grant is restricted to the recording shell's main frame and a user gesture. Video tracks are released immediately. Finish collects the clips, including when triggered by Home or a recording limit. Cancel releases the tracks and discards the session.
- **Model.** Controls → AI Settings → Teach Mode selects the provider and model for analysis and replay (default OpenAI `gpt-6-luna`). Keys are shared per provider: OpenAI uses the main key, then the voice key; Gemini uses the voice key, then the main key. Uploaded videos always use Gemini.
- **Analysis.** The model receives the normalized events, selected screenshots and narration. With OpenAI, each audio clip is first transcribed with `gpt-transcribe`; Gemini receives the audio directly. Clear spoken instructions alone can produce a draft. Narration is the source of intent; narrated steps are added even when not demonstrated, and narration wins over the demonstration. Run-dependent items (an email, a search result) become `dynamic` steps with a `selectionRule` and an `example`; they never store a recorded target. A clicked list row with long text is also treated as dynamic. Generated content (queries, research, email bodies) is never a parameter. Run-wide `guidelines` are saved with the task. Review the ordered outcomes, editable parameters and delivery destination on Tasks before saving.
- **Replay.** Saved tasks use the Teach Mode provider and model, falling back to the Auto-Nav settings when that provider has no key. A `task` step describes an outcome such as finding matching email or delivering a report. Runs use current site data. Dynamic steps are re-chosen by rule on every run, with the teaching example shown only as something not to reuse. Click/type steps on fixed controls keep recorded target hints. Replay has a 150-step minimum budget and a 300-step ceiling.
- **CAPTCHAs** (`auto_nav/captchaGate.js`, orchestrator option `waitForCaptcha`, on for Auto Navigate and saved tasks; adds `CAPTCHA_RULE` to the system prompt). Before each step the task tab is checked for an unsolved reCAPTCHA, hCaptcha, Turnstile, Cloudflare check, Arkose or text CAPTCHA. If one is found, the run pauses: the task tab comes forward, the panel badge shows Waiting, and an in-page prompt ("Solve the CAPTCHA", Continue / Stop task) appears. It lives in isolated world 1213 inside a closed shadow root styled via CSSOM, so it works under strict CSP and Trusted Types. The run resumes when the widget's token is filled, the page moves on, or the user presses Continue (no re-prompt on that page). The model can also call `wait_for_captcha`, and a `done(success=false)` that blames a CAPTCHA becomes a pause, at most 3 times. Waits give up after 10 minutes. The agent never solves CAPTCHAs itself.
- **Sign-in** (same gate and prompt). A visible, empty password or one-time-code field (`pageChecks.secretKindOf`) pauses the run unless the user gave one: for Auto Navigate a password/code written in the goal, for a saved task a sensitive input entered for the run (orchestrator option `goalSecrets`; its generated goal mentions passwords without giving any). The prompt reads "Sign in to continue", puts the caret in the field, and combines with a CAPTCHA on the same page. Typing alone never resumes the run: submitting the form, the field going away, or Continue does. A `type_text`/`paste_text` into such a field runs only with a value the user gave, and is then masked as `••••••` in results and the panel. Any other value pauses for the user (panel tool `sign_in`). The snapshot shows these fields as `(filled by the user)` and never includes their values; `read_text` refuses them. A `done(false)` that blames a missing sign-in also becomes a pause.
- **Popups.** A CAPTCHA or secret field under a popup (`pageChecks.coverOf`: a modal layer, or a fixed/absolute layer over ~45% of the viewport) does not pause the run. The snapshot shows `POPUP OPEN: "…"; close it with [n]` and marks the hidden elements `(behind popup)`, so the agent closes the popup first. An explicit pause on a covered widget highlights the popup's close button instead.
- **Saved sign-ins.** While teaching, the tab recorder sends a password field's value outside the event (`secret`); `RecordingSession` keeps it per site origin with the username typed on that site (a username-like field, else the last text field on the password's page). The event log shows only `<PASSWORD, hidden>`, so the analysis never sees it. Password steps become `secret: 'password'` steps (no value, no parameter); a `{{password}}` the model still makes is rewritten. One-time codes become `secret: 'code'` steps the user types at the gate and are never captured; card fields stay sensitive parameters. The review dialog lists each sign-in with a "Save the password" checkbox. Saved passwords go to the OS keychain (`teach_mode/taskSecretsStore.js`, service `<app>-tasks`, account `<workflowId> <origin>`); `workflows.json` keeps `signIns: [{ origin, username }]`. On replay (`workflows:run` → orchestrator option `credentials`), before each step `captchaGate.fillSignIn` fills an empty, visible, uncovered, non-`new-password` password field (and an empty username field next to it) on a page of exactly that origin. A `type_text` into that password field types the saved password whatever the model wrote. Each saved password is used at most 3 times per site per run; after that the gate asks the user. The goal prompt lists only site + username, and the password is masked in results and the panel. Forget per site from the task menu; deleting a task deletes its passwords.
- **Store:** `electron-store` file `workflows.json`. Passwords typed while teaching are kept only in the OS keychain (above); one-time codes and card details are masked in the preload and never persisted.

---

## Auto-Nav execution

Auto-Nav allows 150 actions per run. The page snapshot (`domSnapshotBuilder.js`, max 110 elements) lists native controls first. Remaining slots go to elements that page scripts make clickable, such as a `<tr>` with a click handler. These are found through the outermost `cursor: pointer` box, `:hover` cursor rules, `onclick` handlers, React/Vue click props, and click listeners read through the DevTools protocol (`getEventListeners`; attached only for the snapshot). A listener on a table or list marks its rows. Such elements show as `clickable` and are clicked with real mouse input on a point that hits them. The shared orchestrator keeps the goal, current snapshot, named working notes, recent action summaries and up to three complete tool exchanges. Notes and the prepared document live in memory for that run. Task tabs include the initial tab, tabs opened by the agent, and links opened from those tabs. Stop cancels an in-flight provider call or rate-limit wait.

- Use `read_text` with its continuation offset for long sources. `save_note` carries findings and their source URLs across pages.
- `create_document` builds an editable Word package (headings, lists, tables, bold/italic); `create_spreadsheet` builds an Excel workbook from Markdown tables or tab-separated rows (`## Name` = sheet). `save_document` writes the prepared file to Downloads; the run summary shows Open / Show-in-folder chips. A `done` while the prepared file is still only in memory saves it to Downloads when the goal names no site or recipient. Otherwise the model is sent back, at most twice, with Docs, Sheets or upload steps that match the file type; the panel shows this as a reminder, not an error. A successful `write_cells` counts as delivering a prepared workbook. Builders live in `ai/features/documents/officeDocuments.js` (shared with Ask AI, whose answers get Word/Excel export buttons via `scripts/generatedFiles.js`). `attach_document` transfers that generated file to a web upload input or file chooser. `paste_content` uses the system clipboard and the focused web editor for formatted documents or tab-separated spreadsheet rows.
- Gmail, Word for the web, Docs, Sheets and Drive workflows operate through the signed-in browser session. Their pages supply the evidence for sent, uploaded or saved status.

## AI Provider System

Providers configured in `src/main/ai/settings/aiCatalog.js`.

**Default provider:** `gemini` (`gemini-2.5-flash`). OpenAI default: `gpt-6-luna`.

Catalog models are `{ id, label }` and appear as dropdowns in Controls. The Custom provider has no list and keeps a text field. OpenAI tool calls use the Responses API, because GPT-6 models only support function calling there; reasoning models get `reasoning.effort` instead of `temperature`.

**To add a new provider:**
1. Add entry to `AI_PROVIDER_CATALOG` in `aiCatalog.js`
2. Create `src/main/ai/providers/<name>Provider.js`
3. Wire into `ask_ai` and/or `auto_nav` services

**API keys** are stored securely via **keytar** (OS keychain). Never store keys in `electron-store` or plain files.

---

## Voice Input System

**File:** `src/renderer/scripts/voiceInput.js`

**Architecture:**
```
Mic → MediaRecorder (local webm/opus) → IPC voice:transcribe → Gemini 1.5 Flash → text → input field
```

### Why not Web Speech API?
`webkitSpeechRecognition` in Electron streams audio to Google's cloud via a chunked HTTP upload. This fails in Electron's network sandbox (`ERR_FAILED / -2`). `MediaRecorder` captures audio locally and sends bytes over IPC instead.

### Reusable singleton API
```js
// Works on any page that loads voiceInput.js:
window.voiceInputManager.start(inputOrTextareaElement)
window.voiceInputManager.start(el, { append: true })  // append mode
window.voiceInputManager.stop()
```

### Where it's wired
| Page/Panel | Button | Target field |
|---|---|---|
| Home Screen | `.voice-btn` | `#google-search` |
| Ask AI panel | `#ask-ai-voice-btn` | `#ask-ai-input` |

> **Note:** `HomeScreen.html` is a separate document loaded in a BrowserView. `voiceInput.js` must be included explicitly in it — it is not inherited from `index.html`.

### Requirements
- **Gemini API key** set in Controls → AI Settings
- Gemini free tier: 1,500 requests/day (plenty for voice use)

---

## Design System

**Tokens:** `src/renderer/styles/theme.css` — linked by *every* page (shell + internal pages), together with `scripts/theme.js` in `<head>`.
- Palette: `--c-primary #ABD5E9`, `--c-secondary #A6C0F1`, `--c-tertiary #C6A5F1` (Ghost Mode), `--c-quaternary #A6F1C9` (Auto Navigate / success), `--c-quinary #000`, `--c-brand #D9443F` (primary CTAs, Teach recording). Text on pastels uses `--on-pastel`.
- Surfaces: `--bg` → `--surface` → `--surface-2` → `--surface-3`; text `--text-primary/secondary/muted`; semantic `--accent`, `--ghost`, `--success`, `--danger` (+ `-soft` tints).
- Font: `--font-sans` = Aeonik (files in `assets/fonts/`, not bundled) → DM Sans fallback.
- Theme: `localStorage['lightSail-theme']` = system|light|dark → `<html data-theme>`. Internal pages share the file:// origin, so changes propagate via the `storage` event. Use `window.lightSailTheme.set()`.
- Asset slots with fallbacks (`lightSailTheme.mountLogo` / `mountSiteIcon`): `assets/images/brand/logo.png`, `assets/icons/brands/<id>.svg`.

**Shell layout:** frameless window (`titleBarStyle: 'hidden'` + `titleBarOverlay` on Win/Linux, `hiddenInset` on macOS). `#chrome` = tab strip (`-webkit-app-region: drag`; interactive children must be `no-drag`) + toolbar + Teach bar. Tab views start at `#chrome`'s height with `sidebarWidth: 0`. Overlay colours follow the theme via `window.windowChrome.setTitleBarColors` → `window:titlebar-colors`.

**Layout state classes on `#app`:**
- `ask-ai-open` slides the panel in from the right. A ResizeObserver synchronizes the native view to the animated viewport, including resize, reversal and reduced-motion mode. The reload icon follows Electron load events for the active tab.
- `auto-nav-mode` — switches the Ask AI side panel input between page Q&A and Auto Navigate

**Internal pages are single-instance.** `TabsManager._findInternalTab()` keys them by file name (Home is exempt). `createTab`, `navigateTab` and in-page link clicks (`will-navigate`) switch to the open tab instead of opening another one; a `#section` in the requested URL is followed (e.g. toolbar Downloads → `HistoryScreen.html#downloads`).

**Entry points:** toolbar ☆ = bookmark the page, ⬇ = History → Downloads, bookmark icon = Bookmarks screen. Home: bookmarks rail on the left (Controls gear at its foot), History + Tasks bottom-right. Controls no longer contains History, Downloads or Bookmarks.

---

## Running the App

```bash
npm start    # Launches Electron (no build step needed)
npm test     # Isolated Electron regression using local pages, synthetic audio and scripted provider responses
```

Electron loads files directly from `src/` — no bundler/transpiler required.

---

## Conventions

### Main process
- **CommonJS only** — `require()` not `import` (`"type": "commonjs"` in package.json)
- All IPC registrations go in `ipcHandlers.js`
- AI business logic lives in `ai/providers/` and `ai/features/`
- Never expose Node.js APIs to renderer directly — always use `contextBridge`

### Renderer process
- Plain vanilla JS — no framework, no bundler
- Scripts loaded via `<script src="...">` in HTML files
- Use only bridged APIs: `window.tabs`, `window.ai`, `window.agent`, `window.electronAPI`
- `window.voiceInputManager` — shared singleton, loaded explicitly per page

### CSS
- Global styles in `main.css`; page-specific in separate CSS files
- Always use CSS variables for colours — never hardcode hex values inline
- Glassmorphism: `backdrop-filter: blur()` + semi-transparent backgrounds

### Security
- `contextIsolation: true`, `nodeIntegration: false` (enforced in `main.js`)
- API keys in OS keychain (keytar) only — never in localStorage or electron-store
- No sensitive data passed as IPC payloads beyond what's needed per request

---

## Common Gotchas

1. **Mic permission** — `session.defaultSession.setPermissionRequestHandler` must be called in `main.js` to allow `media`/`microphone`. Without it `getUserMedia` is silently denied.

2. **Web Speech API is broken in Electron** — Do not use `SpeechRecognition`/`webkitSpeechRecognition`. Use `MediaRecorder` + `voice:transcribe` IPC → Gemini.

3. **BrowserView layout sync** — Call `window.tabs.updateLayout(bounds)` whenever sidebar width or panel visibility changes. `sendLayoutBounds()` in `index.js` centralises this.

4. **HomeScreen is isolated** — It loads as a separate HTML document in a BrowserView. Any shared script (e.g. `voiceInput.js`) must be explicitly included in `HomeScreen.html` via its own `<script>` tag.

5. **IPC invoke vs send** — `ipcRenderer.invoke` returns a Promise (use for operations needing a response). `ipcRenderer.send` is fire-and-forget.

6. **Gemini model naming** — The Gemini provider normalises model IDs: `gemini-2.5-flash` is passed as-is; bare names like `2.5-flash` are prefixed with `gemini-` automatically.

7. **Tab preloads are sandboxed** — `viewPreload.js` can only `require('electron')`, so the Teach Mode recorder lives inline in it.

8. **Don't redeclare bridged globals** — a top-level `let bookmarks` / `const downloads` in a page script collides with the contextBridge global of the same name and the whole script fails to run.

9. **Shell overlays sit behind tab views** — anything modal (e.g. the Teach Mode review dialog) must be rendered inside an internal page (Tasks screen), not in `index.html`.
