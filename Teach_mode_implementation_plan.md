# Teach Mode — Implementation Plan

> **Goal**: The user teaches LightSail a repetitive task once, by doing it while Teach Mode records, or by uploading a screen recording. LightSail analyzes the recording, turns it into a named, runnable **Task** (workflow), and lists it on a **Tasks** screen. Clicking **Run** makes the browser perform the task by itself.

**Decisions this plan is built on**

| Topic | Decision |
|---|---|
| Capture | **Hybrid**: a live recording logs real DOM events (clicks, typing, navigations, selectors) **plus** periodic and event-triggered tab frames. An uploaded video uses video-only analysis. |
| Analysis | Gemini (multimodal) turns the event log and frames (or the video) into a structured workflow JSON |
| Execution | **AI-guided replay**: the existing auto-nav `AgentOrchestrator` gets the saved steps as a plan, plus hints about the recorded element targets |
| Parameters | **Auto-detected**: typed values that look variable become `{{params}}`, and the user fills them in on Run (prefilled with the recorded values) |
| Storage | **Local only**: electron-store for workflow JSON, `userData/workflows/<id>/` for thumbnails. Ghost Mode tabs cannot record. |

---

## Table of Contents

1. [High-Level Architecture](#1-high-level-architecture)
2. [User Flows](#2-user-flows)
3. [Folder Structure & File Manifest](#3-folder-structure--file-manifest)
4. [Data Model — Workflow Schema](#4-data-model--workflow-schema)
5. [Phase 1 — Storage + Tasks Screen + Toolbar Button](#5-phase-1--storage--tasks-screen--toolbar-button)
6. [Phase 2 — Recorder (DOM events + frames)](#6-phase-2--recorder-dom-events--frames)
7. [Phase 3 — Homepage Toggle + Recording Bar](#7-phase-3--homepage-toggle--recording-bar)
8. [Phase 4 — Workflow Analyzer (Gemini)](#8-phase-4--workflow-analyzer-gemini)
9. [Phase 5 — Review & Save Dialog](#9-phase-5--review--save-dialog)
10. [Phase 6 — Workflow Runner (AI-guided replay)](#10-phase-6--workflow-runner-ai-guided-replay)
11. [Phase 7 — Upload Recording Path](#11-phase-7--upload-recording-path)
12. [IPC Contracts & Preload Bridges](#12-ipc-contracts--preload-bridges)
13. [UI / Design Spec](#13-ui--design-spec)
14. [Safety, Privacy & Limits](#14-safety-privacy--limits)
15. [Edge Cases](#15-edge-cases)
16. [Testing Checklist](#16-testing-checklist)
17. [Build Order / Milestones](#17-build-order--milestones)

---

## 1. High-Level Architecture

```
┌──────────────────────────── RENDERER: shell (index.html) ─────────────────────────────┐
│  Toolbar: [◀][▶][⟳] [ address bar ] [Bookmarks] [Tasks]* [Download] [Ask AI]           │
│  Recording bar* (visible only while recording):  ● Recording 00:42 · 7 actions [Done][✕] │
│  Ask AI panel (auto-nav mode) ── reused to stream steps while a Task runs                │
└───────────────┬─────────────────────────────────────────────────────────────▲─────────┘
                │ window.teach / window.workflows (preload.js)                │ teach:state
                ▼                                                             │ agent:step/status
┌──────────────────────────────────── MAIN PROCESS ───────────────────────────┴─────────┐
│  ipcHandlers.js                                                                       │
│     │                                                                                 │
│     ├── TeachModeService ── RecordingSession ── FrameCapturer (capturePage)           │
│     │        │                  ▲ teach:event (from viewPreload recorder)             │
│     │        │                  └ did-navigate / did-navigate-in-page (main events)   │
│     │        ▼                                                                        │
│     │   EventNormalizer ──▶ WorkflowAnalyzer ──▶ Gemini (events + frames | video)    │
│     │                               │                                                 │
│     │                               ▼ draft workflow (valid? name? steps? params?)    │
│     ├── WorkflowStore (electron-store + userData/workflows/<id>/)                     │
│     │                                                                                 │
│     └── AutoNavService.startWorkflow() ── WorkflowRunner                              │
│                                              ├─ param substitution                    │
│                                              ├─ plan prompt (promptTemplates)         │
│                                              ├─ TargetResolver (recorded selector →   │
│                                              │    snapshot index hints)               │
│                                              └─ AgentOrchestrator (existing loop)     │
│                                                   └─ ActionExecutor (existing tools)  │
└───────────────────────────────────────────────────────────────────────────────────────┘
                ▲                                                ▲
                │ teach:event (capture-phase listeners)           │ window.teach / window.workflows
┌───────────────┴──────────────┐                ┌────────────────┴───────────────────────┐
│ Web tab (viewPreload.js)     │                │ Internal tabs (viewPreload.js, file://) │
│ Recorder: armed only while   │                │ HomeScreen.html  → Teach Mode toggle    │
│ this tab is being recorded   │                │ TasksScreen.html → list / review / run  │
└──────────────────────────────┘                └────────────────────────────────────────┘
```

**Key design choices**

- **Recording lives in the main process, keyed by tab.** The home page only *starts* it. After the user navigates away from home, the shell's recording bar is the control surface.
- **The recorder runs in the tab preload (isolated world)**, not code injected into the page's main world. Pages can't see or spoof it, and because the preload re-runs on every navigation, the recorder re-arms automatically. Main accepts `teach:event` only from the `webContents.id` being recorded.
- **Frames come from `webContents.capturePage()`, not `desktopCapturer`.** Only the page content is captured (no LightSail chrome, no other windows, no OS permission prompt), and the files are small. Gemini samples video at about 1 fps anyway, so an event-triggered frame plus a 2 s heartbeat frame carries the same information. This is the "screen recording" from the user's point of view.
- **The review/save dialog is shown inside the Tasks screen** (an internal tab), not as a modal in the shell. Shell modals sit *behind* the tab's WebContentsView (z-order), which is the same reason the Ask AI panel resizes the view instead of overlaying it.
- **Execution reuses auto-nav.** No new action engine. The orchestrator gains three options (explicit `webContents`, a custom goal prompt, `maxSteps`) and an optional per-step hint injector.

---

## 2. User Flows

### 2.1 Teach by doing

```
Home tab → toggle "Teach Mode" ON
   → main: TeachModeService.start(tabId)  (refuses in Ghost tabs / if a run is in progress)
   → recording bar appears in shell, home shows "Recording… do your task now"
User performs the task (search, click, type, navigate…)
   → recorder streams events; FrameCapturer grabs frames
User clicks [Done] in the recording bar  (or toggles Teach Mode OFF on home)
   → session stops → Tasks tab opens/focuses in "review" state with "Analyzing…" card
   → WorkflowAnalyzer → draft
      ├─ valid   → Save dialog: Name (prefilled), description, steps, parameters → [Save]
      └─ invalid → "Couldn't find a repeatable task: <reason>"  [Try again] [Discard]
[✕] in recording bar = cancel (discard, no analysis)
```

### 2.2 Teach by upload

```
Tasks screen → [Upload recording]  (also a small "or upload a recording" link under the home toggle)
   → main shows native file dialog (mp4 / webm / mov, ≤ 200 MB)
   → same review state → Gemini Files API → analyzer (video mode) → Save / invalid
```

### 2.3 Run a task

```
Tasks screen → [Run] on a card
   → task has parameters? → inline form (prefilled with recorded values) → [Start]
   → main: new tab at workflow.startUrl, switched to and focused
   → Ask AI panel opens in Auto Navigate mode, streaming steps ("Step 3/6 · Click 'Search'")
   → done → card updates: "Last run just now ✓" (or ✕ with error)
   [Stop] available in Ask AI panel and on the running card
```

---

## 3. Folder Structure & File Manifest

### New files

```
src/
├── main/
│   └── ai/
│       ├── core/
│       │   └── geminiFiles.js                 # NEW: Files API upload + poll-until-ACTIVE + delete
│       │                                      #      (extracted from voice:transcribe, then shared)
│       └── features/
│           └── teach_mode/
│               ├── teachModeService.js        # Session lifecycle, state broadcast, analysis orchestration
│               ├── recordingSession.js        # One recording: event buffer, frame list, timers, listeners
│               ├── frameCapturer.js           # Throttled capturePage → resized JPEG (nativeImage)
│               ├── eventNormalizer.js         # Merge keystrokes, collapse scrolls, drop noise, mask secrets
│               ├── workflowAnalyzer.js        # Gemini calls (live: events+frames, upload: video)
│               ├── analyzerPrompts.js         # System prompt + response JSON schema
│               ├── workflowSchema.js          # JSDoc types, validateWorkflow(), param helpers
│               ├── workflowStore.js           # CRUD over electron-store + asset folder
│               ├── workflowRunner.js          # Param substitution, plan prompt, run, stats update
│               ├── targetResolver.js          # Recorded selectors → data-autonav-index hints
│               └── teachModeTypes.js          # Constants: limits, states, event types
├── renderer/
│   ├── components/
│   │   └── TasksScreen.html                   # NEW internal page
│   ├── scripts/
│   │   ├── tasksScreen.js                     # List, review/save dialog, param form, run state
│   │   └── teachModeBar.js                    # Shell recording bar (timer, counter, Done/Cancel)
│   └── styles/
│       ├── tasks.css                          # Tasks screen
│       └── teach_mode.css                     # Recording bar (shell)
```

### Modified files

| File | Change |
|---|---|
| `src/main/ipcHandlers.js` | Register `teach:*` and `workflows:*` channels; instantiate `TeachModeService`, `WorkflowStore`; pass to `AutoNavService` |
| `src/main/TabsManager.js` | `_getInternalTabTitle` → `'Tasks'`; emit hooks for tab close/navigate so a session can auto-stop; add `createTabAndGetWebContents(url)` helper for runner |
| `src/main/ai/features/auto_nav/agentOrchestrator.js` | `run(prompt, opts)` accepts `{ webContents, goalPrompt, maxSteps, beforeStep }` (defaults keep today's behaviour) |
| `src/main/ai/features/auto_nav/autoNavService.js` | `startWorkflow(workflow, params)` using the same `isRunning` lock |
| `src/main/ai/features/auto_nav/promptTemplates.js` | `buildWorkflowGoalPrompt(workflow, params)`, `buildStepHint(hints)` |
| `src/preload/viewPreload.js` | Recorder section (armed on `teach:arm`); expose `window.teach`, `window.workflows` on internal pages |
| `src/preload/preload.js` | Expose `window.teach` (state, finish, cancel) for the shell recording bar; `window.tasks.open()` |
| `src/renderer/index.html` | Tasks button after `#bookmarks`; recording bar markup; load `teachModeBar.js`, `teach_mode.css` |
| `src/renderer/scripts/index.js` | Wire Tasks button; include recording-bar height in `sendLayoutBounds()`; open Ask AI panel in auto-nav mode on `workflow:run-started` |
| `src/renderer/components/HomeScreen.html` | Teach Mode toggle next to Ghost Mode; "or upload a recording" link |
| `src/renderer/scripts/homeScreen.js` | Toggle wiring + state sync; disable when Ghost Mode is on |
| `src/renderer/styles/home.css` | Teach toggle styles (red accent variant of the ghost toggle) |
| `src/renderer/styles/main.css` | New tokens: `--rec: #ff5c5c; --rec-glow: rgba(255,92,92,0.35);` |
| `CLAUDE.md` | Document Teach Mode, new IPC channels, gotchas |

> **Why the recorder is inline in `viewPreload.js`:** tab views don't set `sandbox:false`, so Electron's default sandbox applies and the preload can only `require('electron')`, not relative files. Keep the recorder in a clearly fenced `// ── Teach Mode recorder ──` section (~200 lines).

No new npm dependencies. `electron-store` and `fetch` (Node 20+) cover everything.

---

## 4. Data Model — Workflow Schema

Stored in electron-store under key `workflows` as `{ [id]: Workflow }`, with `schemaVersion` for future migrations.

```js
/** @typedef {Object} Workflow
 * @property {1}        schemaVersion
 * @property {string}   id               // crypto.randomUUID()
 * @property {string}   name             // user-given, ≤ 60 chars
 * @property {string}   description      // one line, AI-suggested, editable
 * @property {'recording'|'upload'} source
 * @property {string}   startUrl         // first real page (never file://)
 * @property {string}   siteHost         // "www.daraz.pk", shown on card
 * @property {string=}  thumbnail        // relative path in userData/workflows/<id>/thumb.jpg
 * @property {Param[]}  parameters
 * @property {Step[]}   steps
 * @property {Stats}    stats
 * @property {number}   createdAt
 * @property {number}   updatedAt
 */

/** @typedef {Object} Param
 * @property {string}  key            // "query"  → used as {{query}} in steps
 * @property {string}  label          // "Search term"
 * @property {string}  defaultValue   // recorded value ("" when sensitive)
 * @property {boolean} sensitive      // password/OTP → never persisted, asked every run
 */

/** @typedef {Object} Step
 * @property {string} id
 * @property {'navigate'|'click'|'type'|'select'|'press_key'|'scroll'|'wait'|'copy'|'paste'} action
 * @property {string} description     // human-readable: "Click the 'Add to cart' button"
 * @property {string=} url            // navigate
 * @property {string=} value          // type/select; may contain {{param}}
 * @property {boolean=} pressEnter
 * @property {Target=} target         // click/type/select
 */

/** @typedef {Object} Target       // from the recorded event (live only; video → text/role only)
 * @property {string=} text          // visible text / value
 * @property {string=} role          // button, link, textbox…
 * @property {string=} ariaLabel
 * @property {string=} placeholder
 * @property {string[]=} selectors   // ranked candidates, best first
 */

/** @typedef {Object} Stats
 * @property {number} runCount
 * @property {number=} lastRunAt
 * @property {'completed'|'error'|'stopped'=} lastRunStatus
 */
```

The step actions are deliberately aligned with the existing `TOOL_DEFINITIONS` (`click`, `type_text`, `navigate`, `scroll`, `wait`, `select_option`, `copy_to_clipboard`, `paste_text`), so the agent can map plan steps directly onto tools.

**`workflowStore.js` API**: `list()` (sorted by `updatedAt` desc), `get(id)`, `create(draft)`, `update(id, patch)`, `remove(id)` (also deletes the asset folder), `recordRun(id, status)`.

---

## 5. Phase 1 — Storage + Tasks Screen + Toolbar Button

Build the visible shell first, using a hard-coded sample workflow, so the UI can be reviewed early.

1. `workflowStore.js` + `workflowSchema.js` (`validateWorkflow` rejects missing name/steps, clamps lengths, strips unknown keys).
2. IPC `workflows:list/get/update/delete` (§12).
3. **Toolbar button** in `index.html`, directly after `#bookmarks`, same `.bookmarks-btn` class:
   ```html
   <button class="bookmarks-btn" id="tasks" title="Tasks">
     <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
       <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" stroke-width="1.4"/>
       <path d="M6.5 6l3 2-3 2V6z" fill="currentColor"/>
     </svg>
   </button>
   ```
   `index.js`: `tasksBtn.addEventListener('click', () => window.tabs.create(TASKS_SCREEN_PATH))`. The existing dedup in `createTab` focuses an already-open Tasks tab.
4. `TasksScreen.html` + `tasksScreen.js` + `tasks.css`: list, empty state, rename/delete (layout in §13).
5. `TabsManager._getInternalTabTitle`: `if (url.includes('TasksScreen.html')) return 'Tasks'`.

**Done when:** the Tasks button opens the screen, the sample task renders, and rename/delete persist across restarts.

---

## 6. Phase 2 — Recorder (DOM events + frames)

### 6.1 Session lifecycle (`teachModeService.js`, `recordingSession.js`)

```
IDLE ──start(tabId)──▶ RECORDING ──finish()──▶ ANALYZING ──▶ REVIEW (draft) ──save/discard──▶ IDLE
                          │                        │
                          └──cancel()──▶ IDLE      └──error/invalid──▶ REVIEW (invalid)
```

- One session at a time (globally). `start` refuses if: tab is Ghost, an agent/task run is in progress, or a session already exists.
- `start(tabId)`:
  1. `webContents.send('teach:arm', { sessionId })` → the recorder in that tab begins sending.
  2. Attach main-side listeners on that `webContents`: `did-navigate`, `did-navigate-in-page`, `did-finish-load` (re-send `teach:arm` after each load, since the preload restarts with every document), `destroyed`.
  3. Start `FrameCapturer` (2 s heartbeat).
  4. Broadcast `teach:state` `{ state:'recording', tabId, startedAt, actionCount }` to the shell and internal pages.
- Navigation from the home page to a search URL is captured by `did-navigate`, so the home search itself becomes a `navigate` step. No recording happens on `file://` pages.
- `finish()` → disarm, stop timers, normalize → analyzer. `cancel()` → disarm, drop the buffer.
- Hard caps: 10 min or 300 raw events → auto-finish with a toast "Recording limit reached".

### 6.2 Recorder in `viewPreload.js`

Capture-phase listeners on `document` (so `stopPropagation` in page code doesn't hide events). They are active only while armed:

| DOM event | Recorded as | Notes |
|---|---|---|
| `click` (pointer) | `click` | Resolve to the nearest interactive ancestor (`a, button, [role=button], input, label, [onclick]`) |
| `input` | `input` | **Debounced 600 ms**; send the final value only |
| `change` on `<select>` | `select` | Option text + value |
| `keydown` Enter / Tab / Escape | `key` | Only these keys; normal keystrokes are covered by `input` |
| `submit` | `submit` | |
| `copy` / `paste` | `copy` / `paste` | Paste content is **not** recorded, only the target |
| `scroll` (window) | `scroll` | Throttled; normalizer collapses consecutive scrolls into one |

Each event carries an **element descriptor**:

```js
{ tag, role, text: innerText.slice(0,80), ariaLabel, placeholder, name, type, href,
  selectors: [ '#id', '[data-testid="…"]', '[name="q"]', 'button:has-text("Search")'*, 'main > div:nth-of-type(2) > button' ],
  rect: { x, y, w, h }, isSensitive }
```
\*`has-text` is stored as a hint string only; `targetResolver` interprets it (it's not valid CSS).

Selector ranking: `id` (if not auto-generated-looking, e.g. no long digit runs) → `data-testid`/`data-test`/`data-qa` → `name` → `aria-label` → unique text match → short `nth-of-type` path.

**Sensitive fields**: `type=password`, `autocomplete` containing `cc-`/`one-time-code`/`current-password`, or names matching `/pass|otp|cvv|card/i` → `isSensitive: true`, **value replaced with `""`** before it leaves the page.

Transport: `ipcRenderer.send('teach:event', { sessionId, t: Date.now(), type, url, el, value })`. Main drops anything whose `event.sender.id` isn't the recorded tab or whose `sessionId` doesn't match.

### 6.3 Frames (`frameCapturer.js`)

- `webContents.capturePage()` → `nativeImage.resize({ width: 1024 })` → `toJPEG(70)` (~60–120 KB).
- Triggers: 2 s heartbeat, **immediately before handling** each click/submit/key event (the recorder sends a `pre` ping on `pointerdown`, before the `click`), and 800 ms after each navigation.
- Each frame stores `{ t, eventIdx? }` so the analyzer can pair it with an event. Frames are held in memory only (cap 120, oldest heartbeat frames are dropped first). Nothing is written to disk except the chosen thumbnail.
- Optional nicety: the recorder briefly outlines the clicked element (2 px `--rec` outline, 300 ms) so the frame shows *what* was clicked. This also gives the user visual feedback that the click was captured.

### 6.4 `eventNormalizer.js`

- Merge `input` bursts on the same element → one `type` with the final value; attach a following `key Enter` as `pressEnter: true`.
- Drop clicks on the input that is typed into right afterwards (focus clicks).
- Collapse scroll runs; drop scrolls followed by no action within 5 s (idle reading).
- Drop `navigate` events caused by a preceding click (same URL within 3 s). The click is the intent.
- Output: compact numbered list (each event ≤ 1 line of JSON) for the prompt.

**Done when:** a 6-action task produces a clean normalized log and ~10–20 frames, and the password value is verified to never appear in the log.

---

## 7. Phase 3 — Homepage Toggle + Recording Bar

### 7.1 Home Screen toggle

Add next to `.ghost-mode-container`, reusing the same component structure so both pills match:

```html
<div class="teach-mode-container">
  <button id="teach-mode-btn" class="ghost-mode-btn teach-mode-btn" type="button" aria-pressed="false"
          title="Teach LightSail a task by doing it once">
    <span class="ghost-mode-icon-box"><!-- record/graduation icon --></span>
    <span class="ghost-mode-label">Teach Mode</span>
    <span class="ghost-toggle-track"><span class="ghost-toggle-thumb"></span></span>
  </button>
  <button id="teach-upload-link" class="teach-upload-link" type="button">or upload a recording</button>
</div>
```

- ON → `window.teach.start()`; status hint: *"Recording — do your task now, then press Done in the bar above."*
- Disabled with tooltip while Ghost Mode is ON (and the reverse: Ghost toggle is disabled while recording).
- OFF while recording → same as **Done**.
- On load: `window.teach.getState()` to reflect the current state.

### 7.2 Recording bar (shell)

A slim bar (32 px) between `#toolbar` and `#viewport`, hidden unless `teach:state.state === 'recording'`:

```
● Recording  00:42  ·  7 actions                                   [ Done ]  [ ✕ ]
```

- Pulsing red dot (`--rec`), glass background, `aria-live="polite"` counter.
- **Layout:** the WebContentsView is positioned by `sendLayoutBounds()`, so the bar's height must be added to the top offset there. Otherwise the view covers the bar (see Gotcha #3 in CLAUDE.md).
- `teachModeBar.js` listens to `teach:state`; `Done` → `window.teach.finish()`, `✕` → `window.teach.cancel()` (built-in "Discard recording?" inline confirm, since `confirm()` dialogs are avoided).
- Keyboard: `Ctrl+Shift+D` = Done while recording (registered in `applicationMenu.js`).

---

## 8. Phase 4 — Workflow Analyzer (Gemini)

### 8.1 Provider resolution

Analysis needs multimodal input, so it requires **Gemini**. Reuse the key lookup from `AutoNavService._getAutoNavSettings()` (extract it into a shared helper `resolveGeminiSettings()`). If there is no Gemini key: review state shows *"Teach Mode needs a Gemini API key — set one in Controls → AI Settings"* with a button that opens Controls. Execution still works with OpenAI, because the runner uses auto-nav settings.

Model: the user's selected Gemini model (default `gemini-2.5-flash`). Use `generationConfig: { responseMimeType: 'application/json', responseSchema }` for structured output.

### 8.2 Request shape

**Live recording** (`contents[0].parts`):
1. Text: system instructions (below).
2. Text: normalized event log, numbered `E1…En`.
3. Up to **24 frames** as `inlineData` (image/jpeg), each preceded by a text label `"Frame at E5 (before click)"`. Selection: all event-paired frames first, then heartbeat frames spread evenly.

**Upload**: Files API upload via `geminiFiles.js` → `fileData: { mimeType, fileUri }` + the same instructions, minus the event log (and without selectors in targets).

### 8.3 Prompt (`analyzerPrompts.js`): key instructions

```
You are analyzing a recording of a user demonstrating a browser task so it can be automated.
1. Decide if this is a coherent, repeatable task (at least 2 meaningful actions toward a goal).
   Idle browsing, only scrolling, or unrelated actions → valid=false with a short reason.
2. Produce the MINIMAL ordered steps that achieve the goal. Remove mistakes, backtracking,
   redundant clicks and accidental actions.
3. Reference recorded events by id (sourceEvents: ["E4"]) so targets can be linked to selectors.
4. Identify values the user would likely change per run (search terms, names, dates, quantities,
   addresses) as parameters; replace them in steps with {{key}}. Do NOT parameterize fixed
   UI choices (menu items, filter labels). Values from sensitive fields → sensitive=true.
5. Suggest a short action-style name (≤ 5 words, e.g. "Search Daraz for product")
   and a one-line description.
Never invent steps you cannot see in the recording.
```

**Response schema** (abbreviated):
```js
{ valid: boolean, reason?: string, name: string, description: string, startUrl: string,
  parameters: [{ key, label, defaultValue, sensitive }],
  steps: [{ action, description, url?, value?, pressEnter?, sourceEvents?: string[],
            target?: { text?, role? } }] }
```

### 8.4 Post-processing

- `validateWorkflow()`; if JSON is malformed, retry once with "Return valid JSON only".
- For each step with `sourceEvents`, copy `selectors/ariaLabel/placeholder` from the recorded event into `target` (live only).
- `startUrl` fallback: first `did-navigate` URL that isn't `file://`.
- Local pre-check **before** calling Gemini: < 2 normalized actions → invalid without spending an API call.
- Thumbnail: the frame at the most "central" event → `userData/workflows/<draftId>/thumb.jpg` (moved on save, deleted on discard).
- Budget: ~24 frames × ~258 tokens + log ≈ 8–10k input tokens per analysis, comfortably inside the free tier.

---

## 9. Phase 5 — Review & Save Dialog

When analysis starts, main opens/focuses the Tasks tab and pushes `teach:draft` updates. `tasksScreen.js` renders a modal **inside the Tasks page**:

```
┌───────────────────────────── New task ─────────────────────────────┐
│ [thumb]  Name  [ Search Daraz for product          ]               │
│          Description  [ Searches Daraz and opens the first result ] │
│                                                                     │
│ Inputs (asked each run)                                             │
│   Search term     [ wireless mouse ]                                │
│                                                                     │
│ Steps (5)                                                    ▾ hide │
│   1  Open daraz.pk                                              ✕   │
│   2  Type {{Search term}} in the search box and press Enter     ✕   │
│   3  Click "Sort by: Price low to high"                         ✕   │
│   4  Open the first product                                     ✕   │
│   5  Click "Add to cart"                                        ✕   │
│                                                                     │
│                                         [ Discard ]  [ Save task ]  │
└─────────────────────────────────────────────────────────────────────┘
```

- Name is required, autofocused and pre-selected (Enter saves).
- Steps can be removed (✕), not edited (keeps v1 small). Parameter labels and defaults are editable.
- States: **Analyzing** (spinner + "Reading 12 actions…"), **Invalid** (reason + [Try again] which restarts recording on the original tab, [Discard]), **Error** (API error + [Retry analysis], keeping the buffer in memory until discard).

---

## 10. Phase 6 — Workflow Runner (AI-guided replay)

### 10.1 Orchestrator refactor (backwards compatible)

```js
async run(prompt, {
  webContents = this.tabs.getActiveWebContents(),
  goalPrompt  = buildGoalPrompt(prompt),
  maxSteps    = MAX_STEPS,
  beforeStep  = null          // async (webContents, snapshot) => string|null  (extra hint text)
} = {})
```
The existing `agent:start` call sites don't change.

### 10.2 `workflowRunner.js`

1. Validate params: required non-sensitive params default to recorded values; sensitive params come only from the run form and are never stored.
2. Substitute `{{key}}` in step `value`/`url`/`description`.
3. Open a **new tab** at `startUrl` (`TabsManager.createTab` → wait for `did-finish-load`, 15 s timeout). The user's current tab is never hijacked.
4. Build the goal prompt:
   ```
   Perform this saved task exactly. Follow the plan in order; adapt only if the page differs
   (e.g. a popup, a moved button). Do not perform actions outside the plan.
   Task: Search Daraz for product
   Plan:
   1. Open https://www.daraz.pk
   2. Type "wireless mouse" in the search box and press Enter
   ...
   Call done when the final step is complete, with a one-line summary.
   ```
5. `beforeStep` hint via **`targetResolver.js`**: for the next likely plan step, try its recorded `selectors` in the page (`document.querySelector` inside `executeJavaScript`, plus a text match for `has-text` hints). If an element matches and carries a `data-autonav-index`, append:
   `Hint: plan step 3's recorded target ("Sort by: Price low to high") is element [17].`
   "Next likely step" = the last completed tool call count, a simple counter. Good enough as a hint, and the LLM still decides.
6. `maxSteps = steps.length * 2 + 5`.
7. Stream via the existing `agent:step` / `agent:status` channels. Main also sends `workflow:run-started` `{ workflowId, tabId }` so the shell opens the Ask AI panel in auto-nav mode, and `workflow:run-finished` `{ workflowId, status }` so the Tasks screen updates its card.
8. `WorkflowStore.recordRun(id, status)`.

`AutoNavService.startWorkflow()` shares the existing `isRunning` lock, so a Task run and a manual auto-nav run can't overlap, and `agent:stop` stops either.

---

## 11. Phase 7 — Upload Recording Path

1. `teach:upload` (invoke, from Tasks or Home): main shows `dialog.showOpenDialog` with filters `mp4, webm, mov`. **The file never passes through the renderer**: main reads it from disk.
2. Checks: ≤ 200 MB, ≤ 10 min (if the duration can't be read cheaply, rely on Gemini's error).
3. `geminiFiles.uploadAndWait(buffer, mimeType)` → poll until `ACTIVE` (timeout 120 s) → analyzer (video mode) → `files.delete` afterwards (best effort).
4. Video-only steps have `target.text/role` but no selectors, so the runner relies on the LLM plus text hints. This is fine because AI-guided replay doesn't need selectors.
5. Progress states in the review card: *Uploading… → Processing video… → Analyzing…*

**Refactor first:** move the existing Files API code out of `voice:transcribe` (`ipcHandlers.js` ~L299–380) into `geminiFiles.js` and make voice use it too. This avoids duplicating ~80 lines.

---

## 12. IPC Contracts & Preload Bridges

### Main ⇄ renderer channels

| Channel | Type | Payload → Result | Exposed to |
|---|---|---|---|
| `teach:start` | invoke | `()` → `{ ok, error? }` (uses the sender's tab) | Home |
| `teach:finish` | invoke | `()` → `{ ok }` | Shell, Home |
| `teach:cancel` | invoke | `()` → `{ ok }` | Shell, Home |
| `teach:get-state` | invoke | `()` → `TeachState` | Shell, Home, Tasks |
| `teach:upload` | invoke | `()` → `{ ok, canceled? }` | Home, Tasks |
| `teach:state` | on | `TeachState { state, tabId?, startedAt?, actionCount? }` | Shell, Home, Tasks |
| `teach:draft` | on | `{ draftId, phase, draft?, reason?, error? }` | Tasks |
| `teach:draft:save` | invoke | `{ draftId, name, description, parameters, removedStepIds }` → `Workflow` | Tasks |
| `teach:draft:discard` | invoke | `{ draftId }` | Tasks |
| `teach:draft:retry` | invoke | `{ draftId }` | Tasks |
| `workflows:list` | invoke | `()` → `Workflow[]` (steps omitted, `stepCount` added) | Tasks |
| `workflows:get` | invoke | `id` → `Workflow` | Tasks |
| `workflows:update` | invoke | `{ id, patch: { name?, description? } }` | Tasks |
| `workflows:delete` | invoke | `id` | Tasks |
| `workflows:run` | invoke | `{ id, params }` → `{ ok, error? }` | Tasks |
| `workflows:changed` | on | `()`: list changed, refetch | Tasks |
| `workflow:run-started` / `run-finished` | on | `{ workflowId, tabId?, status? }` | Shell, Tasks |
| `teach:arm` / `teach:disarm` | main → tab | `{ sessionId }` | Recorder |
| `teach:event` | tab → main (send) | raw event (validated by sender id) | Recorder |

### Preload additions

**`viewPreload.js`** (internal pages only, via the existing `isInternalPage()` guard):
```js
contextBridge.exposeInMainWorld('teach', {
  start, finish, cancel, getState, upload,
  saveDraft, discardDraft, retryDraft,
  onState: cb => ..., onDraft: cb => ...
})
contextBridge.exposeInMainWorld('workflows', {
  list, get, update, remove, run, onChanged, onRunFinished
})
```
**`preload.js`** (shell): `window.teach = { finish, cancel, getState, onState }`, plus `window.workflowEvents.onRunStarted(cb)`.

The recorder part of `viewPreload.js` exposes **nothing** to the page. It only listens to `teach:arm`/`teach:disarm` and sends `teach:event`.

---

## 13. UI / Design Spec

Follows the existing glassmorphism dark system and only uses CSS variables. New tokens in `main.css`: `--rec`, `--rec-glow`.

### Tasks screen (`TasksScreen.html`)

```
Tasks                                           [ ⤒ Upload recording ]
Repeat anything you've taught LightSail with one click.
[ 🔍 Search tasks ]

┌──────────────────────────────────┐  ┌──────────────────────────────────┐
│ [favicon] Search Daraz for product│  │ [favicon] Download monthly invoice│
│ Searches Daraz and adds the first │  │ Logs into portal, downloads PDF   │
│ 5 steps · daraz.pk · 1 input      │  │ 7 steps · portal.example.com     │
│ Last run 2d ago ✓            ⋯    │  │ Never run                    ⋯   │
│                       [ ▶ Run ]   │  │                       [ ▶ Run ]  │
└──────────────────────────────────┘  └──────────────────────────────────┘
```

- Card info is deliberately limited to: **favicon + name, one-line description, step count · site · input count, last-run status**.
- `⋯` menu: Rename, View steps (read-only popover), Delete (inline "Delete? Yes / No").
- Run with inputs → the card expands in place with input fields + [Start] / [Cancel].
- Running card: Run button → **Stop**, subtle animated border in `--accent`, "Step 3 of 5…".
- Grid: `repeat(auto-fill, minmax(280px, 1fr))`; single column at narrow widths.
- Empty state: illustration + *"No tasks yet. Turn on **Teach Mode** on the home page and do a task once. LightSail will learn it."* + [Upload recording].
- Favicon: `https://www.google.com/s2/favicons?domain=<host>&sz=32` (the same approach the tab strip uses; generic globe fallback).

### Home toggle

Same pill as Ghost Mode, with the active thumb/track in `--rec` and a pulsing dot when ON. `body.teach-mode-active` mirrors `body.ghost-mode-active`.

---

## 14. Safety, Privacy & Limits

| Concern | Handling |
|---|---|
| Passwords / OTP / card data | Masked in the preload before IPC; stored as `sensitive` params with an empty default; asked every run; never persisted |
| Frames contain personal data | In memory only, sent to Gemini only on Done, discarded afterwards (only the thumbnail is kept). Shown in the recording hint: *"Screenshots of this tab are sent to Gemini for analysis."* |
| Ghost Mode | Teach Mode disabled in Ghost tabs; Ghost toggle disabled while recording |
| Event spoofing by pages | Recorder runs in the isolated preload world; main validates `sender.id` + `sessionId` |
| Runaway runs | `maxSteps` cap, existing dialog auto-dismiss, Stop always available |
| Risky final actions (pay, send, delete) | Goal prompt: *"If a step would submit a payment, send a message, or delete data, do it only if it is an explicit plan step."* Optional v2: per-step "confirm before" flag |
| Limits | 10 min / 300 events per recording; 200 MB uploads; 24 frames per analysis; 100 saved tasks (soft cap with a message) |

---

## 15. Edge Cases

| Case | Behaviour |
|---|---|
| Recorded tab closed mid-recording | Auto-finish if ≥ 2 actions, else cancel with a toast |
| User switches tabs while recording | v1: recording stays bound to the original tab; the bar shows "Recording tab 3, switch back"; events from other tabs are ignored. (Multi-tab workflows are v2.) |
| Link opens a new tab / popup during recording | Log a `navigate` to the popup URL in the same workflow and note it in the bar; v1 runner navigates the same tab |
| SPA route changes | Captured via `did-navigate-in-page` |
| Cross-origin iframes (payment widgets, embeds) | Preload doesn't run in subframes by default, so clicks inside them aren't logged; frames still show them and Gemini can describe them as text targets |
| App quit while recording | Session discarded (nothing persisted until Save) |
| Site requires login | Runs in the persistent session, so existing cookies apply; if logged out, the agent may stop with an error, shown on the card |
| CAPTCHA / 2FA | Agent stops with an error; card shows "Needs you: CAPTCHA" |
| Gemini returns malformed JSON | One retry, then the Error state with [Retry analysis] |
| Run requested while auto-nav is running | `workflows:run` → `{ ok:false, error:'Another task is running' }` |

---

## 16. Testing Checklist

The project has no test runner, so these are manual scenarios. Run each one with `npm start`.

- [ ] Toggle Teach Mode on home → bar appears, view shifts down, timer counts
- [ ] Google search + click result + click a button → Done → valid draft with a `{{query}}` param
- [ ] Login form → password never appears in the main-process log (add a debug dump behind `TEACH_DEBUG=1`)
- [ ] Only scroll for 20 s → Done → "not a repeatable task" without an API call
- [ ] Cancel → nothing saved, no Gemini request
- [ ] Ghost tab → Teach toggle disabled
- [ ] Save → appears in Tasks, survives restart; rename/delete work
- [ ] Run with changed param → opens new tab, Ask AI panel streams steps, card shows ✓
- [ ] Stop mid-run → status `stopped` on card
- [ ] Run while another run is active → clear error
- [ ] Upload a 30 s mp4 of a task → valid draft; upload a 250 MB file → rejected
- [ ] No Gemini key → helpful message with "Open Controls"
- [ ] Voice transcription still works after the `geminiFiles.js` refactor

---

## 17. Build Order / Milestones

| # | Milestone | Main files | Demo-able result |
|---|---|---|---|
| 1 | Store + Tasks screen + toolbar button | `workflowStore`, `workflowSchema`, `TasksScreen.*`, `index.html` | Tasks screen lists a sample task |
| 2 | Orchestrator refactor + runner | `agentOrchestrator`, `autoNavService`, `workflowRunner`, `promptTemplates` | **Run** on the hand-written sample task works end-to-end |
| 3 | Recorder + normalizer + frames | `viewPreload`, `recordingSession`, `frameCapturer`, `eventNormalizer` | Debug dump of a clean event log |
| 4 | Home toggle + recording bar | `HomeScreen.*`, `homeScreen.js`, `teachModeBar.js`, `index.js` | Full start → Done UX |
| 5 | Analyzer + review/save dialog | `workflowAnalyzer`, `analyzerPrompts`, `tasksScreen.js` | **Teach → save → run** loop complete (core FYP demo) |
| 6 | Target hints | `targetResolver` | Higher run success rate on recorded tasks |
| 7 | Upload path + `geminiFiles` refactor | `geminiFiles`, `teach:upload` | Upload a video → task |
| 8 | Parameters UI, edge cases, polish, CLAUDE.md | — | Ready for evaluation |

Milestone 2 comes before the recorder on purpose. It proves that execution of a hand-written workflow JSON works before any analysis exists, so recording and analysis problems can be debugged separately from execution problems.

### Possible v2 ideas (out of scope)
Step editing, multi-tab workflows, scheduled runs ("every Monday 9am"), deterministic fast-path replay, per-step "confirm before" flag, export/import of tasks as JSON.
