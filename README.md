# LightSail

An AI-powered desktop browser built on Electron, developed as a Final Year Project.

LightSail is a multi-tab Chromium browser with AI built into how you browse:
- Ask questions about the page you're reading.
- Have an agent carry out a task across websites.
- Teach the browser a routine once by showing it, then replay it.
- Search your history by asking a question in your own words.
- Dictate into any of these by voice.

API keys stay in the operating system's keychain. Ghost tabs leave no history. History is indexed on your own computer.

---

## Features

### Browser
- **Tabs in the title bar**: a frameless window with tabs in the title bar and a toolbar below them. Each tab is an isolated `WebContentsView`.
- **Smart address bar**: tells URLs, localhost and IP addresses, bare domains and search queries apart. The default search engine is configurable.
- **Ghost Mode**: private tabs in their own in-memory session. They have no shared cookies or logins, are never recorded in history, and their storage is wiped when the tab closes.
- **Home screen**: search box, wallpapers (built-in or a local image), a bookmarks rail, and shortcuts to History and Tasks.
- **Library**: History (pages, searches and downloads), Bookmarks (☆ in the toolbar) and a download manager with pause, resume and cancel.
- **Light, dark or system theme**, shared by the shell and all internal pages.

### Ask AI
- A side panel that answers questions about the current page. It uses the page's title, URL, your selected text and the cleaned-up page content.
- Answers can be exported as **Word (.docx)** or **Excel (.xlsx)** files.

### Auto Navigate
- An autonomous agent that clicks, types, scrolls, reads and switches tabs to complete a goal you describe, with up to 150 actions per run.
- It keeps working notes across pages. It can also build Word documents and Excel workbooks, then attach them to upload fields or paste them into web editors.
- It works in your signed-in session, for example in Gmail, Google Docs and Sheets, or Word for the web. **Stop** cancels the run immediately, even during an AI request.

### Teach Mode
- **Record**: show LightSail a task once. It captures your clicks and typing plus screenshots, and optionally your **voice narration** and device audio. Device audio works on Windows only.
- **Analyze**: an AI model turns the recording into a reusable task with ordered steps, editable parameters and general guidelines. Steps that depend on the run, such as "open the newest unread email", are chosen fresh each time.
- **Upload instead**: you can upload a screen recording rather than recording live.
- **Review and run**: check and save tasks on the **Tasks** screen, then run them again whenever you need.

### Smart History (local RAG)
- **Ask in plain language**, for example:
  - "What did I download on Dec 23?"
  - "That supercar article"
  - "Summarize what I read today about EV batteries"
- **On-device index**: page titles and the readable text of pages you visit are indexed on your computer. The embedding model is `all-MiniLM-L6-v2`, run with ONNX Runtime in a background process.
- **Hybrid ranking**: results are ranked by meaning plus keyword match, so they match what you mean, not only the exact words.
- **Detailed answers**: questions like "summarize", "compare" or "what did it say" get structured answers. Each fact cites the page it came from ([1], [2]), and you can click a citation to open that page.
- **Privacy**:
  - Saved page text stays on your computer.
  - Only the passages relevant to a question are sent to your AI provider when it writes the answer.
  - Sign-in, mail and payment pages, pages with a password field, and Ghost tabs are never saved.
  - Turn off **Remember page text** on the History screen to stop saving page text and delete what was saved.

### Voice input
- Dictate into the Ask AI panel, the Home search and Smart History.
- Audio is recorded locally with `MediaRecorder` and transcribed by Gemini or OpenAI. You choose which one in the settings.

---

## Architecture

```
                   +------------------------------------------------+
                   |                 Electron main                   |
                   |  main.js · TabsManager · ipcHandlers            |
                   |  History / Bookmark / Download managers         |
                   |  AI features: ask_ai · auto_nav · teach_mode ·  |
                   |  history_search · documents                     |
                   +-----+-----------------------+-----------------+--+
                         |                       |                 |
              IPC (contextBridge)        IPC (restricted)    utilityProcess
                         |                       |                 |
          +--------------v------+   +------------v--------+   +----v-------------------+
          |  Shell window       |   |  Tab views          |   |  History index worker  |
          |  index.html         |   |  (WebContentsView)  |   |  page store · local    |
          |  tabs, toolbar,     |   |  web pages +        |   |  embeddings · hybrid   |
          |  Ask AI panel,      |   |  internal screens   |   |  retrieval             |
          |  Teach bar          |   |  viewPreload.js     |   +------------------------+
          |  preload.js         |   +---------------------+
          +---------------------+
                         |
            +------------v-------------------------------+
            |  LLM gateway → Gemini · OpenAI · Custom    |
            +--------------------------------------------+
```

### Security
- **Isolation**: `contextIsolation: true` and `nodeIntegration: false` everywhere. Renderers only use APIs bridged by the preloads.
- **Restricted handlers**: sensitive IPC (AI settings, history, bookmarks, Teach Mode, saved tasks) only answers internal `file://` pages. Websites loaded in a tab get none of these bridges.
- **Keys**: API keys are stored with `keytar` in Windows Credential Manager, macOS Keychain or Linux Secret Service. They are never kept in `electron-store`, `localStorage` or plain files.
- **Masked inputs**: Teach Mode hides password, one-time-code and card inputs from the AI while recording. A password you type while teaching can be saved with the task (a checkbox on the review dialog) in the OS keychain, never in `workflows.json`. On later runs LightSail fills it in itself, only on the site where it was typed, and the AI never sees it. One-time codes and card details are never saved.

---

## Project structure

```
lightSail/
├── assets/
│   ├── fonts/                 # Aeonik (DM Sans is the fallback)
│   ├── icons/                 # Toolbar and brand icons
│   └── images/                # Logo, wallpapers, avatars
├── scripts/
│   └── workflow-smoke.js      # Regression test (npm test)
├── src/
│   ├── config/url.js          # Backend endpoints (auth, custom chat)
│   ├── main/                  # Electron main process
│   │   ├── main.js            # Entry point: windows, permissions, startup
│   │   ├── TabsManager.js     # Tab views, layout, history recording, page capture
│   │   ├── ipcHandlers.js     # All IPC channels
│   │   ├── HistoryManager.js / BookmarkManager.js / DownloadManager.js
│   │   ├── menus/             # Application and context menus
│   │   └── ai/
│   │       ├── core/          # LLM gateway (text + tool calling)
│   │       ├── providers/     # Gemini, OpenAI, custom chat
│   │       ├── settings/      # Provider catalog, settings store, keychain secrets
│   │       └── features/
│   │           ├── ask_ai/          # Page Q&A
│   │           ├── auto_nav/        # Autonomous agent: orchestrator, tools, DOM snapshots
│   │           ├── teach_mode/      # Recording, analysis, saved tasks, replay
│   │           ├── history_search/  # Smart History + local RAG index (utility process)
│   │           └── documents/       # Word / Excel builders
│   ├── preload/
│   │   ├── preload.js         # Bridge for the shell window
│   │   └── viewPreload.js     # Bridge for tab views (internal pages get more)
│   ├── renderer/
│   │   ├── index.html         # Browser shell
│   │   ├── components/        # Home, Controls, History, Bookmarks, Tasks, Profile screens
│   │   ├── scripts/           # UI logic, voice input, Teach Mode bar, theme
│   │   ├── ai/features/       # Ask AI and Auto Navigate panel clients
│   │   └── styles/            # theme.css tokens, main.css, per-screen styles
│   └── utils/                 # Address-bar parsing, formatting helpers
├── CLAUDE.md                  # Developer notes: IPC channels, conventions, gotchas
├── architecture.md
└── package.json
```

---

## Getting started

### Prerequisites
- **Node.js 20 or newer** and npm.
- **Build tools**, only needed if `keytar` has no prebuilt binary for your platform:
  - **Windows**: Visual Studio C++ Build Tools
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux**: `build-essential`, `python3` and `libsecret-1-dev`

### Install and run

```bash
git clone https://github.com/sandhu02/LightSail.git
cd LightSail
npm install
npm start
```

Electron loads files directly from `src/`, so there is no build step.

On first launch, Smart History downloads its embedding model once (about 23 MB, from the Hugging Face hub). If you're offline, history search still works by keyword and the model loads later. To ship the model with the app instead, place it in `assets/models/Xenova/all-MiniLM-L6-v2/`. That folder is git-ignored.

### Tests

```bash
npm test
```

This runs an isolated Electron regression test against local fixture pages, synthetic audio and scripted AI responses. It needs no API keys and no network. It covers:
- the shell UI
- Teach Mode recording and replay
- an Auto Navigate run
- the Controls settings
- Smart History page capture and cited answers

---

## Configuring AI

Open **Controls → AI Settings**:

| Setting | Providers | Default |
|---|---|---|
| Main AI (Ask AI, Auto Navigate, Smart History) | Gemini, OpenAI, Custom | Gemini `gemini-2.5-flash` (OpenAI: `gpt-6-luna`) |
| Teach Mode (analysis and replay) | OpenAI, Gemini | OpenAI `gpt-6-luna` |
| Voice transcription | Gemini, OpenAI | Gemini `gemini-3.5-transcribe` |

- Paste a key and click **Save**. Each provider has one key, shared by the features that use that provider.
- Smart History uses the main provider if it's Gemini or OpenAI. Otherwise it uses any saved Gemini or OpenAI key. With no key at all, it still finds and ranks results, but gives no written answer.
- **Custom** sends questions to your own chat backend. Set its address in `src/config/url.js` (`CHAT_SERVER_URL`; Google sign-in uses `AUTH_SERVER_URL` / `AUTH_URL`).

---

## Where data is stored

| Data | Location |
|---|---|
| History, bookmarks, saved tasks, settings | `electron-store` JSON files in Electron's `userData` folder |
| Smart History index (page text + embeddings) | `userData/history-index/` |
| Embedding model | `userData/models/` |
| Download history | `~/.lightSail/downloads.json` |
| API keys, saved task passwords | OS keychain, via `keytar` |
| Generated Word/Excel files | Your Downloads folder |

---

## Roadmap

- [x] Core browser: tabs, address bar, downloads, Controls, themes, Ghost Mode
- [x] Ask AI with Gemini, OpenAI and Custom providers, plus keychain storage
- [x] Auto Navigate agent with research notes and Word/Excel output
- [x] Teach Mode: record with narration, analyze, save and replay tasks
- [x] Library: History, Bookmarks and Smart History with a local RAG index
- [x] Voice input across the browser
- [ ] Model Context Protocol (MCP) integration for external tools
- [ ] Packaged installers (electron-builder, with ONNX Runtime unpacked from the asar archive)

---

## Contributing

1. Fork the repository and create a branch: `git checkout -b feature/your-feature`.
2. Read `CLAUDE.md` for the IPC map, conventions and common gotchas.
3. Run `npm test` before opening a pull request.
4. Open a pull request that explains the problem and the change.

---

## License

ISC
