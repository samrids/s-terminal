# AGENTS.md — s-terminal

> s-terminal (by Samrid Somboon) is based on n-terminal by Atchari Wacheesat (upstream: https://github.com/atchari/n-terminal, Electron). It began as this repository's Tauri 2 port, n-terminal-tauri (separate since 2026-12-04), and was renamed s-terminal on 2026-12-05 (owner decision). It has its own app id (`dev.sterminal.app`) and config folder (`%APPDATA%\s-terminal`). The original author is always credited (About dialog, README, LICENSE, installer copyright). Internal names stay as they were: `window.nterm`, `NTermApi`, the `NTERM_*` environment variables.

A Windows terminal app built for working with Claude Code. It must render **Thai correctly** (vowels above/below the line and tone marks must not disappear or shift), and it organizes tabs by project folder, with colors.

> Owner: Noom (Thai-speaking). Reply to the user in Thai, but write code, comments, and commit messages in English.

---

## 1. Goals

1. Thai renders correctly in Claude Code (`claude`), at least as well as Windows Terminal.
2. Tabs and projects can be colored; tabs can be renamed.
3. Tabs are grouped by project folder in a left-hand sidebar.
4. Projects, their terminals, and colors persist across restarts.
5. Each project can show its working tree in the sidebar, and files open in the tab bar next to the terminals for quick edits (e.g. `.env`). Open files follow changes made on disk (e.g. by Claude) live. (Owner decision, 2026-12-03.)
6. Each project has a Source Control section (git): branch, ahead/behind, staged/unstaged changes, stage/unstage, commit, fetch/pull/push, and a side-by-side diff per file. (Owner decision, 2026-12-04.)
7. Each terminal shows what Claude is doing (working / waiting for you / done), with a Windows notification when Claude needs you or finishes in a terminal you aren't looking at. (Owner decision, 2026-12-05.)

## Non-goals (for now)

- No SSH client, split panes, plugin system, or theme marketplace
- No macOS/Linux support (Windows 10/11 only, but don't write code that blocks porting later)
- No AI features inside the terminal
- The file editor is for quick edits only: no IntelliSense/LSP or multi-root search
- Git is the everyday loop only (status, stage, commit, fetch/pull/push, diff): no branch management, history, stash, merge-conflict editor, or discard

---

## 2. Tech Stack

| Layer | Choice | Note |
|---|---|---|
| Shell | Tauri 2 (Rust backend, WebView2) | Ported from Electron (2026-12-04). The Electron build is the upstream repo |
| Build | Vite + TypeScript (strict) for the renderer; Cargo for `src-tauri/` | |
| UI | React 19 + Zustand (state) | Plain CSS / CSS Modules, no UI framework |
| Terminal renderer | `@xterm/xterm` | **Same version as VS Code** (see §4.1) |
| xterm addons | `@xterm/addon-unicode11`, `@xterm/addon-webgl`, `@xterm/addon-fit`, `@xterm/addon-web-links`, `@xterm/addon-search`, `@xterm/addon-serialize` | The first two are the ones VS Code uses for text rendering |
| PTY | Own ConPTY wrapper in Rust (`src-tauri/src/conpty.rs`), modelled on node-pty's `conpty.cc` | Uses the **same conpty.dll / OpenConsole.exe as VS Code** (copied from the `node-pty` npm package by `scripts/copy-conpty.cjs`; node-pty itself is never loaded) |
| Persistence | `%APPDATA%\s-terminal\config.json` | Atomic write: write a temp file, then rename. Every start that loads it fine copies it to `config.bak.json`. A damaged file (unreadable, invalid JSON, not an object) is never treated as "no config": it is renamed to `config.corrupt-<date-time>.json` and `config.bak.json` is loaded (else defaults), with a warning box and a log line; if it cannot be renamed, nothing is saved that session (2026-12-08). First run copies an earlier build's config once (read only): `%APPDATA%\n-terminal-tauri\config.json` (before the rename), else the Electron build's `%APPDATA%\n-terminal\config.json` (with this build's font defaults) |
| Editor | CodeMirror 6 (`codemirror` + `@codemirror/*` language packs, one-dark theme, `@codemirror/merge` for diffs) | Approved by the owner 2026-12-03 (files) and 2026-12-04 (diffs) |
| Git | The `git` CLI via `tokio::process::Command` (no git library, no shell) | Must be installed on the machine |
| Packaging | `tauri build` → NSIS installer | |

**Do not** swap the ConPTY source (bundled conpty.dll vs. the one in Windows) or the PTY code without asking the user first.

---

## 3. Architecture

```
src-tauri/               # Rust backend (replaces the Electron main process + preload)
  src/lib.rs             # app lifecycle, window, every #[tauri::command] (validates payloads)
  src/applog.rs          # the app's log file (%APPDATA%\s-terminal\logs), rotated, panics included
  src/conpty.rs          # ConPTY: kernel32 or bundled conpty.dll, spawn/resize/close
  src/pty.rs             # sessions: flow control, 5 ms batching, flush-before-kill (VS Code)
  src/shell.rs           # shell resolution, env, prompt hook that reports the cwd (OSC 9;9)
  src/config.rs          # load/save config JSON (atomic, sanitized like the old store.ts)
  src/fsvc.rs            # list/read/write files + folder watchers, limited to project folders
  src/file_drop.rs       # paths of files dropped from Windows Explorer (WebView2 File objects)
  src/git.rs             # git status/stage/commit/fetch/pull/push/diff via the git CLI
  src/peacock.rs         # read/write "peacock.color" in .vscode/settings.json (JSONC)
  src/claude_hook.rs     # Claude Code edit hook: `--claude-hook` mode, named pipe, "before" copies, hook install
  src/claude_context.rs  # context size per terminal, read from the end of Claude's transcript
  src/claude_activity.rs # what Claude is doing now (running tool + short subject), from the same transcript
  src/claude_sessions.rs # past Claude sessions of a project (title, folder, branch), to resume one
  src/claude_watch.rs    # files that change while Claude works (folder watched from prompt until Stop)
  src/hotkey.rs          # system-wide show/hide shortcut
  src/scrollback.rs      # terminal output kept across restarts (one file per saved tab)
  src/sys.rs             # small Windows queries (build number, ...)
  src/window_state.rs    # window size/position/maximized kept across restarts (window.json)
  tauri.conf.json        # window-less config, CSP, bundle (conpty resources)
src/
  renderer/
    lib/tauri-api.ts    # window.nterm (the NTermApi) on top of Tauri invoke/Channel
    App.tsx
    components/
      Sidebar.tsx       # project groups + tab list
      TabBar.tsx
      TerminalView.tsx  # one xterm instance per tab
      FileView.tsx      # one CodeMirror editor per open file
      FileTree.tsx      # working tree in the sidebar
      GitPanel.tsx      # source control section per project
      DiffView.tsx      # side-by-side diff tab (@codemirror/merge)
      ColorPicker.tsx
      QuickOpen.tsx     # Ctrl+P: terminals, projects, files (lib/fuzzy.ts)
      ClaudeInbox.tsx   # tray list of terminals running Claude (+ ClaudeStatusIcon, ClaudeActivityLine, ...)
      ClaudeSessions.tsx # a project's past Claude sessions (right-click a project → Claude sessions…)
      AppMenu.tsx       # ☰ dropdown at the top right (Settings, Keyboard shortcuts, About)
      SettingsDialog.tsx
      AboutDialog.tsx
      ShortcutsDialog.tsx # every keyboard shortcut (list in lib/shortcuts.ts)
    store/              # Zustand stores (workspace, config, claude-status/-context/-edits, git-sync)
    lib/xterm-setup.ts  # central xterm config (font, unicode, addons)
    lib/keys.ts         # shortcutKey(): shortcuts that also work with the Thai layout
  shared/
    types.ts            # types shared by main and renderer
    api.ts              # NTermApi: the full renderer -> main API (window.nterm)
```

### Security rules (mandatory)
- The page gets no Tauri plugin APIs (capabilities: `core:event:default` only); it calls only the app's own commands
- The renderer talks to the PTY only through `window.nterm` (`src/renderer/lib/tauri-api.ts`)
- Validate every command payload in Rust (sessionId must exist, cwd must be a real directory)
- File IPC (`fs.*`) only touches paths inside a project folder that is in the sidebar (`assert_in_project`)
- Claude edit hook: the pipe (`\\.\pipe\s-terminal-<pid>-<random>`) rejects remote clients and keeps the default DACL (only this user can write). Messages are small (no file content); only sessions that exist are accepted. `claude_edit_diff` serves only files a hook reported for that session, so the renderer cannot use it to read other files. The hook never prints and always exits 0.
- Claude context: main reads a transcript only if the hook named it and it is a `.jsonl` file inside Claude Code's own `projects` folder (next to the settings file the hook is installed in); it reads the end of the file (≤ 16 MB) and sends the renderer numbers only (tokens, window, model id), never content. The activity (owner decision 2026-12-06) also sends a tool name and a short subject (≤ 80 chars: a file name, Claude's own description of a shell command, a search pattern or query, a URL's host, an MCP server name), never a command line, a tool's output or a prompt.
- Past Claude sessions (`claude_sessions.rs`): the command takes a project folder (checked with `assert_in_project`) and reads only `.jsonl` files directly inside folders of Claude Code's `projects` folder whose names match it; from each, the end (≤ 2 MB) and the first lines (≤ 256 KB). The renderer gets metadata only: id (a plain id, as it is typed into a shell), title (≤ 200 chars: Claude's `ai-title` or the `/rename` name, which tabs already show), the folder, git branch, entrypoint and mtime; never a prompt or a reply.
- Dropped files (`file_drop.rs`): main reads paths only from WebView2 `File` objects, which exist only for files the user dropped or picked, so the page learns no path it was not given; the message must come from the app's own URL, and no file is read.
- Git IPC takes a project folder (checked with `assert_in_project`); main finds the repository itself. File paths must be repo-relative, inside the repo, not start with `-`, and are always passed after `--`. Git runs with `tokio::process::Command` (never a shell) and `GIT_TERMINAL_PROMPT=0`.

### IPC contract
The core of it; the full API is `NTermApi` in `src/shared/api.ts`, implemented on Tauri `invoke` / events in `src/renderer/lib/tauri-api.ts`.
```ts
// renderer -> main
pty.create({ cwd, shell?, cols, rows }) => { sessionId }
pty.write(sessionId, data)
pty.resize(sessionId, cols, rows)
pty.kill(sessionId)
config.load() => AppConfig
config.save(AppConfig)
dialog.pickFolder() => string | null

// main -> renderer: one ordered Tauri Channel (pty_subscribe) for all sessions
{ kind: 'data', id, data }
{ kind: 'exit', id, code }
```

`pty.rs` batches output for 5 ms (VS Code's `DATA_BUFFER_THROTTLE`) so the channel isn't flooded when Claude Code streams large output.

---

## 4. Thai rendering: the most important requirement

### Background
Claude Code (Ink) calculates string width on its own side. If the terminal counts widths differently, Thai combining marks drift or vanish. Today **Windows Terminal = correct, VS Code integrated terminal = correct, Warp = broken**.

VS Code's terminal uses xterm.js + node-pty, the same stack as ours. So the strategy is **copy VS Code's terminal setup exactly** first, then customize the UI. Don't invent our own config.

### 4.1 Reference implementation: VS Code (MIT license)

Repo: `https://github.com/microsoft/vscode`. Sparse checkout just the terminal parts into `reference/vscode/` (gitignored):

```powershell
# 🖥 PowerShell
git clone --depth 1 --filter=blob:none --sparse https://github.com/microsoft/vscode.git reference/vscode
cd reference/vscode
git sparse-checkout set src/vs/workbench/contrib/terminal src/vs/platform/terminal package.json
```

Files to read before changing `xterm-setup.ts` or `src-tauri/src/pty.rs` (the Electron build's `pty-manager.ts`):

| File | What to take from it |
|---|---|
| `package.json` | Exact versions of `@xterm/*` and `node-pty` |
| `src/vs/workbench/contrib/terminal/browser/xterm/xtermTerminal.ts` | `new Terminal({...})` options, `_updateUnicodeVersion()`, `_enableWebglRenderer()` with its DOM fallback and context-loss handling |
| `src/vs/workbench/contrib/terminal/browser/terminalInstance.ts` | What happens in `onProcessReady`: sets `options.windowsPty`, registers the DA1 CSI handler for ConPTY, `reflowCursorLine` |
| `src/vs/platform/terminal/node/terminalProcess.ts` | node-pty `spawn` options (`useConpty`, `useConptyDll`, `conptyInheritCursor`), kill/spawn throttle, data flush before kill |
| `src/vs/workbench/contrib/terminal/common/terminalConfiguration.ts` | Default values (unicodeVersion, lineHeight, gpuAcceleration, rescaleOverlappingGlyphs) |
| `src/vs/workbench/contrib/terminal/common/terminal.ts` | `DEFAULT_LINE_HEIGHT`, other constants |

Note: VS Code `main` may pin beta versions (e.g. `@xterm/xterm 6.1.0-beta.x`, `node-pty 1.2.0-beta.x`). If you hit problems, check out the tag that matches the user's VS Code version (Help → About), e.g. `git fetch --depth 1 origin tag 1.xx.0`, and use the versions from that tag.

When copying code from VS Code: keep the MIT copyright header and add a `THIRD_PARTY_NOTICES.md` entry. Copy only the pieces we need (functions, constants); don't pull in the VS Code DI/service framework.

### 4.2 Settings to copy from VS Code (verified on VS Code main, Dec 2026)

| Item | VS Code value |
|---|---|
| Unicode | Load `Unicode11Addon`, then `term.unicode.activeVersion = '11'` (default setting `'11'`) |
| Unicode graphemes addon | **Not used** by VS Code. Don't add it |
| `allowProposedApi` | `true` |
| `lineHeight` | `1` on Windows (`DEFAULT_LINE_HEIGHT`; 1.1 on Linux) |
| `rescaleOverlappingGlyphs` | `true` |
| Renderer | `gpuAcceleration: 'auto'` → try WebGL; if it throws, or on `onContextLoss`, dispose it and fall back to the DOM renderer |
| `windowsPty` | After spawn: `term.options.windowsPty = { backend: 'conpty', buildNumber }` |
| DA1 response | When backend is ConPTY, register CSI `c` handler that replies `\x1b[?61;4c` (otherwise ConPTY 1.22+ waits for it, causing a startup delay) |
| node-pty spawn | `useConpty: true` when Windows build ≥ 18309 |
| Kill/spawn | Keep ≥ 250 ms between kill and spawn on ConPTY; flush data for 250 ms before killing |

Font: VS Code uses the editor font by default (`Consolas, 'Courier New', monospace` on Windows). **s-terminal deviates here (owner decision, 2026-12-04):** the default is `'Cascadia Mono', Consolas, 'Leelawadee UI', monospace`, 16 px, lineHeight 1.2, because Consolas cells are narrower than Thai glyphs, which `rescaleOverlappingGlyphs` then squeezes and makes hard to read. Consolas sits before Leelawadee UI (2026-12-07): on a machine without Cascadia Mono (e.g. Windows Server) the cells must come from a monospace font, not from the proportional Leelawadee UI (cells as wide as a `W`, text spaced out); Thai still comes from Leelawadee UI since neither has Thai. A saved copy of the earlier default (`'Cascadia Mono', 'Leelawadee UI', Consolas, monospace`) is moved to the new one on load; a list the user typed is kept. Cell widths still come from Unicode 11, so this changes only how glyphs look. See `docs/thai-test-results.md`. Font family/size stay configurable.

### Thai characters to watch
- Zero-width combining marks (width 0): `U+0E31` (ั), `U+0E34–U+0E3A` (ิ ี ึ ื ุ ู ฺ), `U+0E47–U+0E4E` (็ ่ ้ ๊ ๋ ์ ํ ๎)
- `U+0E33` (ำ, sara am): **width 1** (it is not a combining mark, even though it looks like it has a part above the line)
- Leading vowels `เ แ โ ใ ไ` are ordinary width-1 characters
- `ำ` after a consonant (and tone mark) is written to xterm as NIKHAHIT + [tone] + SARA AA (`lib/thai-display.ts`, owner approval 2026-12-09): xterm shapes each cell alone, so `้` and `ำ` collided in `น้ำ`. Widths are unchanged (1 cell); anything read back from the buffer goes through `fromDisplay`. See `docs/thai-test-results.md`

### 4.3 xterm config (in `lib/xterm-setup.ts` only)
```ts
const term = new Terminal({
  allowProposedApi: true,
  fontFamily: settings.fontFamily,     // default: 'Cascadia Mono', Consolas, 'Leelawadee UI', monospace (VS Code: Consolas, see §4.2)
  fontSize: settings.fontSize,         // default: 16 (VS Code: 14)
  lineHeight: settings.lineHeight,     // default: 1.2 (VS Code on Windows: 1)
  rescaleOverlappingGlyphs: true,
  scrollOnEraseInDisplay: true,
  scrollback: 10000,                   // VS Code: 1000 (does not affect rendering)
  // ...the rest copied from VS Code's defaults; see lib/xterm-setup.ts
});
term.loadAddon(new Unicode11Addon());
term.unicode.activeVersion = '11';
// then: try WebGL (fallback to DOM), set windowsPty, register DA1 handler — copy from VS Code
```
- Settings should still let you switch renderer (`auto` / `webgl` / `dom`) and lineHeight so problems can be debugged on a real machine
- Only change a value away from VS Code's if a Phase 0 test fails, and record the reason in `docs/thai-test-results.md`

### Acceptance test (must pass in Phase 0 before any feature work)
In an s-terminal tab, run `claude` and check each case:

| # | Case | Pass criteria |
|---|---|---|
| T1 | Type `ที่บ้านทำตัวไม่ถูก` in Claude Code's input box | Every vowel and tone mark appears on its base consonant; no gaps |
| T2 | Type `ทำงาน ดำน้ำ` and move with ← → | Cursor doesn't jump; ำ takes 1 cell |
| T3 | Backspace across `ที่` | Deleted cleanly; no stray marks left behind |
| T4 | Ask Claude to reply with a long Thai paragraph | Wraps at the right edge correctly; nothing overlaps |
| T5 | `echo สวัสดีครับ ภาษาไทย` in plain pwsh | Same as Windows Terminal |
| T6 | Resize the window while Thai text is on screen | Reflows correctly |
| T7 | Open the same folder in the VS Code terminal and run T1–T4 side by side | s-terminal looks the same as VS Code |

Record results in `docs/thai-test-results.md` (xterm/node-pty versions, renderer actually in use, pass/fail per case, screenshot) **and report to the user before starting Phase 1**.

---

## 5. Features (Phase 1+)

### Data model
Abbreviated: the real types (more settings, `kind`/`filePath` for file and diff tabs, `renamed`, `claudeSession`, …) are in `src/shared/types.ts`.
```ts
interface Project {
  id: string;
  name: string;            // defaults to the folder name
  path: string;            // absolute path
  color?: string;          // hex, e.g. "#F97316"
  collapsed: boolean;
  groupId?: string;        // sidebar group; missing = not in a group
  order: number;
}

interface ProjectGroup {   // a sidebar folder only: nothing on disk
  id: string;
  name: string;
  color?: string;          // stored in our config (not Peacock)
  collapsed: boolean;
  order: number;
}

interface TabState {
  id: string;
  projectId: string | null; // null = "Ungrouped"
  title: string;            // user-editable
  cwd: string;
  shell: 'pwsh' | 'powershell' | 'cmd' | 'wsl';
  color?: string;           // overrides the project color
  pinned: boolean;          // unused: pinning was dropped (2026-12-03); always false
  startupCommand?: string;  // e.g. "claude"
  order: number;
}

interface AppConfig {
  version: 3;               // v2 (2026-12-04) added groups, v3 (2026-12-08) snippets; older files load without them
  groups: ProjectGroup[];
  projects: Project[];
  tabs: TabState[];         // terminals of projects (ungrouped tabs are not saved)
  snippets: Snippet[];      // for every terminal; a project's own are in Project.snippets
  settings: {
    defaultShell: TabState['shell'];
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
    renderer: 'auto' | 'webgl' | 'dom';   // default 'auto' like VS Code
  };
}
```
Bump `version` and write a migration whenever the schema changes.

### Behavior
- **Sidebar**: lists projects (a project = a root folder); each project expands to show its terminals (e.g. frontend, backend). `+` on a project opens a new terminal at the project root. Projects can be reordered by drag. The tab bar shows the terminals of the selected project.
- **Projects are saved** (owner decision, 2026-12-03): every project in the sidebar, and every terminal inside a project (title, last cwd, shell, startupCommand), is saved and comes back on restart. Restored terminals start their shell lazily, when first shown. Removing a project from the sidebar never deletes the folder.
- **Remember the folder**: the shell reports its working directory on every prompt (OSC 9;9 via a small PowerShell/cmd prompt hook; OSC 7 is also accepted), so a terminal that `cd`s into `frontend/` reopens there next time. If the saved folder no longer exists, fall back to the project root, then home.
- **Add Project**: button → folder picker → create a project from the folder name.
- **Pin**: dropped (owner decision, 2026-12-03). Project terminals are already saved, so pinning adds nothing.
- **Color**: right-click a tab → color picker (8–10 preset colors plus custom hex); for a project, right-click → "Change color…" in its menu. A tab's color shows as a thin strip on the left edge plus a background tint.
- **Peacock**: a project's color *is* its Peacock color (`"peacock.color"` in `<project>/.vscode/settings.json`). Picking a project color writes that one key (creating `.vscode/settings.json` if needed), editing only that spot so comments/formatting and all other settings stay as they were; "No color" writes `""`. We never write `workbench.colorCustomizations`: the Peacock extension watches `peacock.color` and recomputes those itself. Re-read on startup, when projects change, and when the window gets focus. Terminal colors stay in our config. The picker keeps the presets, a hex field and the native color picker (applies when it closes). (Owner decision, 2026-12-04; replaces the read-only rule of 2026-12-03.)
- **Rename**: double-click the tab name or the project name (an empty name reverts to the automatic one).
- **Reorder tabs** (owner decision, 2026-12-06): drag a tab in the tab bar; a blue line shows where it lands (before or after the tab under the pointer, or at the end past the last tab). It changes the tab's `order` within its project, so the sidebar list follows. The drag uses its own data type, so dropping on a terminal types nothing.
- **Reopen a closed tab** (owner decision, 2026-12-06; like browsers and VS Code): Ctrl+Shift+T brings back the most recently closed tab (up to 20, this session only; diff tabs are not kept) at its old place. A terminal gets a new shell in the folder it was in, with its title, color, shell and startup command; if Claude was still running in it (its `claudeSession` was set), it types `claude --resume <id>` as after a restart. A file tab opens the file again. A tab whose project was removed comes back ungrouped (file tabs are skipped).
- **Open Claude here**: button/shortcut that opens a new tab in the project folder and runs `claude`.
- **Tab title**: defaults to the cwd folder name; may update from OSC 0/2 unless the user has renamed it. Claude Code sets the title to its session title (its AI-made `ai-title`, or the `/rename` name) behind a status glyph it animates (`✳` idle, spinner frames such as `◑` while working); the leading glyph (Dingbats, Geometric Shapes, Braille, dots, then a space) is stripped, because tabs show Claude's status themselves, so the title stays still and no glyph is saved (2026-12-06). An unchanged title is not set again (no re-render or config save).
- **Files**: the folder button on a project toggles its working tree (everything except `.git`, loaded per folder, auto-refreshes). Clicking a file opens it as a tab of that project. Ctrl+S saves (line endings and BOM are kept). If the file changes on disk and the tab has no unsaved edits, it reloads live; with unsaved edits a banner offers Reload / Keep mine, and saving over a disk change asks first. Closing a tab or the window with unsaved files asks first. Binary files and files over 5 MB are not opened. Images (png, jpg, gif, webp, bmp, ico, avif; ≤ 30 MB) open as a read-only preview tab instead (owner request, 2026-12-07): fit to the pane, click for 100 %, size and dimensions below, follows changes on disk, closed like any tab (×, Ctrl+W); `fs_read_image` serves only those extensions inside a project, as raw bytes shown through a `blob:` URL (CSP `img-src` allows `blob:`). Diff tabs of an image (Claude's changed files, git changes) show the file as it is now the same way, since images have no text diff. SVG still opens as text. Right-click a file or folder in the tree: Open, New file…, New folder… (inside a folder, next to a file, at the project root from the empty space), Rename…, Delete, Copy relative path (relative to the project root, Windows separators), Copy path, Reveal in File Explorer (owner request 2026-12-07 for new/rename/delete). Names are typed in an inline box (Enter commits, Escape cancels, leaving it commits a changed name; errors show under it); a new file opens as a tab. Main (`fs_create` / `fs_rename` / `fs_delete`) checks the name is one Windows accepts (no `\ / : * ? " < > |`, no reserved device names), never overwrites (rename onto an existing item is refused; a case-only rename is allowed), never touches a project folder itself (`assert_project_item`), and Delete moves to the Recycle Bin (`SHFileOperationW` with `FOF_ALLOWUNDO`; Windows warns if it is too big for the bin) after a confirm. Open file tabs follow a rename (a rename with unsaved edits is refused: save first) and are closed by a delete.
- **Source control**: the branch button on a project toggles its git section. Status refreshes every 4 s while the window has focus, on focus, and after every action (`--no-optional-locks`, commands queued per repo). Commit with nothing staged asks to stage all (like VS Code). Push without an upstream publishes the branch to `origin`. Every project header shows its sync state even when the git section is closed (`↑n` to push, `↓n` to pull, `⇡` not published; polled every 15 s while focused); main fetches each repo with an upstream in the background every 3 min (plain `git fetch`, non-interactive: `GCM_INTERACTIVE=never`, failures ignored). Push/Pull buttons show the counts and are highlighted when there is something to do. Clicking a changed file opens a read-only side-by-side diff tab (HEAD→index for staged, index→working tree for changes; working-tree diffs update live). Right-click a changed file: Open changes, Open file, Stage/Unstage, Reveal in File Explorer, Copy relative path.
- **Reveal in File Explorer**: in the right-click menu of the file tree and of changed files.
- **Sidebar width**: drag the sidebar's right edge (160–640 px, saved in settings); double-click the edge to reset to 240 px.
- **Text size** (owner decision, 2026-12-06; Windows Terminal's keys): Ctrl+= (or Ctrl++, numpad +) / Ctrl+- (numpad -) make the font one px bigger / smaller, Ctrl+0 goes back to the default (16), and Ctrl+mouse wheel over a terminal does the same. It changes the saved font size (8–32), so terminals and file/diff editors follow and Settings shows it. Ctrl+Shift+- is left to the terminal (Ctrl+_ = undo in Claude Code's input). Cell widths still come from Unicode 11, so Thai is unaffected.
- **Window size and position** (owner decision, 2026-12-06): main (`window_state.rs`) keeps the window's last normal bounds (physical pixels) and whether it was maximized in `%APPDATA%\s-terminal\window.json`, saved within 2 s of a change and on exit, so it survives the installer killing the app. The window is created hidden, moved there, maximized if it was, then shown. Bounds whose title bar is not on any connected screen are ignored (default 1200×800). No plugin: the page has no access to it.
- **Project groups** (owner decision, 2026-12-04): the "new group" button in the sidebar header creates a named group (starts in rename mode). Drag a project onto a group header to move it in (at the end), onto another project to go right before it (upper half) or after it (lower half) in that project's group, or onto the "take it out of the group" zone shown while dragging. Right-clicking a project opens its menu: Change color…, Add/Move to group "X" (to the end of that group; a collapsed group expands), Add to a new group…, Remove from group, Claude sessions…, Snippets…, Rename, Remove from sidebar (owner request, 2026-12-04). Groups can be dragged to reorder, renamed (double-click), colored (right-click: same picker; the color tints the header and the rail along its projects, and is saved in our config, not Peacock), collapsed, and deleted (×: its projects stay in the sidebar, ungrouped). Groups are listed first, then projects not in a group.
- **Claude edits** (owner decision, 2026-12-04; like Copilot's "editing file" indicator in VS Code): on start the app adds PreToolUse/PostToolUse (matcher `Edit|MultiEdit|Write|NotebookEdit`), Stop and UserPromptSubmit hooks to Claude Code's user settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`), running this exe with `--claude-hook`; other settings and the user's own hooks are kept, a backup is written the first time, and our entries are updated when the exe moves (entries of the old n-terminal-tauri exe count as ours and are replaced). Terminals get `NTERM_SESSION_ID` and `NTERM_HOOK_PIPE`; outside the app the hook is a no-op. PreToolUse waits until the app has kept a copy of the file, then the terminal's tab shows a pill with the file being edited (also while Claude asks permission). From UserPromptSubmit until Stop (+1.5 s) the folder Claude runs in is also watched recursively (only inside a sidebar project; `.git`, `node_modules` and git-ignored files are skipped), so files Claude changes through Bash count too (owner decision 2026-12-04). A changed file blinks until Claude finishes its turn (at least 4 s), then shows a solid dot. The sidebar lists the files Claude changed under that terminal and the file tree marks them (folders too); the next prompt clears the list and the dots, so they always show the latest turn (owner decision 2026-12-04), and × clears them by hand. Clicking a file opens a read-only diff tab "before Claude's first edit in this turn → now"; for files changed without Edit/Write no copy exists, so the left side is the last commit (HEAD), or empty outside git. Nothing opens on its own (owner choice). Copies live in memory only and are dropped when the list is cleared or the tab closes. **Review** (owner decision 2026-12-13; hover the "Claude changed N files" header) opens one tab per terminal (`kind: 'diff'` with `diff.review` = the terminal's tab id, no `filePath`, never saved) with every file of the list one after another: a sticky header per file (name, folder, "vs. last commit" / "new file" when no copy was kept, `+added −removed` lines from `lib/diff-stats.ts`, Open file) over the same side-by-side diff as the single-file tab (unchanged stretches folded), plus the totals, Expand all / Collapse all. It follows the list live: a new change to a file reloads its diff, a new prompt starts the list over; a closed terminal leaves a note.
- **Claude status per terminal + notifications** (owner decision, 2026-12-05; like Claude Code's agent view, ClaudeTerminal, Chorus): the app also installs PermissionRequest (all tools), Notification (matcher `permission_prompt|elicitation_dialog|elicitation_url_dialog|quota_auto_resume_stale`) and SessionEnd hooks. Each terminal tab, its sidebar row and (most urgent of its terminals) the project header show: spinner = working (UserPromptSubmit / an edit until Stop), amber pulsing dot = waiting for you (PermissionRequest is instant; the Notification text, e.g. "Claude needs your permission to use Bash", becomes the tooltip), ✓ = finished while you weren't looking (cleared when you look). Typing in a waiting terminal (not focus/mouse reports) sets it back to working; Esc/Ctrl+C interrupts fire no Stop, so a "working" terminal with no output for 20 s goes idle (Claude redraws its spinner while working); SessionEnd clears it. When Claude starts waiting or finishes in a terminal you aren't looking at (window unfocused or another tab), the app shows a Windows toast and flashes the taskbar; clicking the toast brings the window forward on that terminal. Settings → "Notify me when Claude needs me or finishes" (default on). Toasts use the AppUserModelID the NSIS installer puts on the Start menu shortcut (= bundle identifier); dev builds borrow PowerShell's. One toast per terminal and kind at most every 5 s.
- **Resume Claude after a restart** (owner decision, 2026-12-06): the app also installs a SessionStart hook, and every hook message carries Claude Code's `session_id` (only if it is a plain id: letters, digits, `-`, `_`, ≤ 64 chars; checked in the hook, in `config.rs` and in the renderer, since it is typed into a shell). The terminal's tab saves it as `claudeSession` (SessionStart also sets the tab's folder to the one `claude` runs in, because `--resume` looks sessions up by folder); SessionEnd removes it. Closing the app kills the shells without a SessionEnd reaching us, so a terminal that still ran Claude keeps its id and, when it starts again (lazily), types `claude --resume <id>` instead of its startup command. The id is dropped as soon as the resume is typed; the resumed session's SessionStart sets it again, so a session that can no longer be resumed is not retried every restart. Not for WSL tabs (the hook does not run there). Settings → "Resume Claude sessions after a restart" (default on).
- **Past Claude sessions** (owner decision, 2026-12-13): right-click a project → "Claude sessions…" lists the Claude Code sessions that ran in its folder or a folder inside it (newest first, at most 50; any entrypoint: CLI, VS Code, the Claude app), in a Quick Open–style box: title (the `/rename` name, else Claude's `ai-title`, else "Untitled session"), how long ago it last changed, branch, subfolder, and "open in a terminal" for one that runs now. Typing filters by title, then branch / folder / id. Enter opens a new terminal of the project in the folder `claude` started in (the first `cwd` of the transcript, or a `relocatedCwd`; not the latest `cwd`, which follows Claude's `cd`) and types `claude --resume <id>` (the tab's `claudeSession` plus a transient `resumeOnStart`, so it works even with "Resume Claude sessions after a restart" off; `startupCommand` becomes `claude`); a WSL default shell is swapped for Windows PowerShell. A session already open goes to its terminal instead; one whose folder is gone is greyed out. Sessions are found through Claude Code's folder names (`<projects>/<cwd with every non-ASCII-alphanumeric character as '-'>`), then kept only if their recorded folder is inside the project; very long paths (which Claude Code shortens with a hash) are matched by their first 200 characters. Results are cached per file (size + mtime). Typing `@` first in Quick Open (Ctrl+P) searches the sessions of every project the same way (owner decision 2026-12-13): newest first with nothing typed, else title, then branch / folder / id, then the project's name; at most 50; Enter does the same as in the dialog. Each project's list is read when `@` is typed and cached for the app's lifetime, so it shows at once next time.
- **Claude inbox** (owner decision, 2026-12-06): a tray button left of ☰ lists every terminal running Claude in three sections: waiting for you (with Claude's message), finished (not seen yet), working; each row shows the project · tab and how long it has been in that state, and clicking it opens that terminal. Its badge counts waiting + finished (amber if anything waits, green otherwise). Ctrl+Shift+J goes to the next terminal that needs you: waiting first (longest waiting first), then finished (oldest first); pressed again it moves to the one after it.
- **Claude context per terminal** (owner decision, 2026-12-06): every hook message also carries `transcript_path`. Main (`claude_context.rs`) reads the end of that JSONL transcript, takes the newest `assistant` line with usage (skipping sidechain and `<synthetic>` lines) and reports its prompt size, `input + cache_creation_input + cache_read_input` tokens, as event `claude:context`; a `compact_boundary` after it means "unknown" until the next request. The window comes from the model id: every current model has 1M tokens, Haiku 4.5 and models before the 4.6 generation have 200K (or 1M with `[1m]` in `requestedModel`, or once usage goes past 200K). It reads after each hook burst (400 ms debounce), every 1.5 s while a turn runs (UserPromptSubmit → Stop), and only when the file changed; SessionEnd clears it. The sidebar row and the Claude inbox show the percentage, and the tab shows it once it reaches 50 %; amber from 70 %, red from 85 %; the tooltip gives tokens / window, the model and (from 70 %) a `/compact` hint.
- **What Claude is doing per terminal** (owner decision, 2026-12-06; replaces the planned TodoWrite checklist, because Claude Code 2.1.x never called TodoWrite/TaskCreate in any of the owner's 259 transcripts): while a turn runs, the same transcript reads (`claude_activity.rs`) find the newest reply and its `tool_use` blocks whose `tool_result` has not arrived yet = the running tool (parallel calls: the first still running, `+n` for the rest); no running tool = "Thinking…". Sent as event `claude:activity` (only while UserPromptSubmit → Stop, only when it changed). Not a PreToolUse hook on every tool: that would start a process for every tool call, also in Claude sessions outside the app (VS Code), since the hook settings are global. A prompt shows "Thinking…" at once and an Edit/Write PreToolUse shows the file at once, before the transcript catches up. Shown as a line under the terminal's sidebar row (e.g. `Bash · Run the tests`, `Read · App.tsx +2`), in the Claude inbox's working rows and in the status spinner's tooltip; Stop / SessionEnd / going idle clears it.
- **Progress on tabs (OSC 9;4)** (2026-12-05; from Windows Terminal): `ESC ] 9 ; 4 ; state ; value` from the running program draws a 2 px bar at the bottom of its tab (1 normal, 2 error, 3 indeterminate, 4 paused, 0 clears; a new prompt or the shell exiting clears it too). Note: Claude Code 2.1.x only emits it for ConEmu, Ghostty ≥ 1.2 and iTerm2 ≥ 3.6.6 (and never when `WT_SESSION` is set), so Claude's activity comes from the hooks above instead; we do not fake ConEmu/Ghostty env vars (it would change how Claude Code draws, and could break Thai). Other tools (e.g. winget) do show progress.
- **Command marks** (owner decision, 2026-12-05; VS Code's shell integration decorations): the PowerShell prompt hook also reports VS Code's OSC 633 sequences (A prompt, B input, E command line from a `PSConsoleHostReadLine` wrapper, C executed, D;0/1 finished; modelled on VS Code's shellIntegration.ps1), cmd's PROMPT reports A/B only (cmd has no exit codes), and OSC 133 is read the same way for shells with their own integration (e.g. WSL). Every command that ran gets a dot in an 8 px gutter left of the terminal: hollow = running, blue = succeeded (grey-blue for cmd: unknown), red = failed. Clicking a dot: Copy command / Copy output. Ctrl+Up / Ctrl+Down scroll to the previous / next command (with a short highlight); while a command runs (e.g. `claude`) the keys go to it. No xterm options changed (decorations only).
- **Overview ruler** (owner decision, 2026-12-12; VS Code, Windows Terminal): the strip under the terminal's scrollbar (xterm `scrollbar.width` 14, the width `fit()` already reserved, so the cell grid is unchanged) shows every command mark in its dot's color (grey running, blue succeeded, red failed) and the find matches, so they can be seen without scrolling.
- **Sticky command header** (owner decision, 2026-12-12; VS Code's terminal sticky scroll): when the first row of the view is inside a command's output and its prompt has scrolled out above, a one-line header over that row shows the command line with its status dot; clicking it scrolls to the command (with the usual highlight), the wheel over it still scrolls. Not for `claude`, `codex`, `gemini`, `copilot`, `clear`/`cls`/`Clear-Host` (VS Code's `stickyScroll.ignoredCommands` default), not in the alternate screen, and not for cmd output once the next prompt came (cmd marks have no C). Logic in `src/renderer/lib/sticky-command.ts`; a DOM overlay, no xterm option.
- **Dev server links** (owner decision, 2026-12-12; from cmux): while a command runs (633/133 C → D, so not cmd), local addresses it prints (`localhost`, `127.0.0.1`, `0.0.0.0`, `[::1]` with a port, or "listening on port N") are listed under that terminal's sidebar row (at most 4, opened as `http(s)://localhost:<port>` in the default browser through the new-window handler). They are cleared when the command finishes, the shell exits or the tab closes. `claude`'s output is never read for them (its replies mention addresses). Logic in `src/renderer/lib/dev-ports.ts`, store `dev-urls-store.ts`.
- **Quick Select** (owner decision, 2026-12-12; WezTerm's Quick Select, Kitty's hints): Ctrl+Shift+Space in a terminal labels every URL, Windows or relative path (with a separator), UUID, IPv4 (+port), git hash (7-40 hex) and number of 4+ digits on screen (soft-wrapped rows joined) with one letter, or two letters for all of them when there are more than 26 (WezTerm's alphabet `asdfqwerzxcvjklmiuopghtybn`; the newest output gets the first labels). Typing a label copies the text; Shift+label pastes it into the terminal (bracketed paste, not run). Letters are read by key position, so the Thai layout works; Backspace takes back a typed letter, Esc / any other key / a click / a resize cancels, and the key that ends it never reaches the shell. Decorations only (no xterm option); not in the alternate screen. Columns come from the buffer's cells, so Thai text before a match does not shift its label. Logic in `src/renderer/lib/quick-select.ts`.
- **Long command finished** (owner decision, 2026-12-08): when a command that ran 15 s or more (from its 633/133 C to D, timed in the page) finishes in a terminal you aren't looking at (same rule as Claude's toasts), the app shows a Windows toast "✓ Command finished" / "✗ Command failed (exit n)" / "Command finished" (no exit code) with the project · tab, the command line (one line, ≤ 100 chars) and how long it took; clicking it opens that terminal. Not for cmd (it sends no C, so no start time) and not for `claude` itself (first word, path and extension ignored), which has its own toasts. Settings → "Notify me when a long command finishes" (`notifyCommands`, default on). Logic in `src/renderer/lib/command-notify.ts`.
- **Output survives a restart** (owner decision, 2026-12-05; VS Code's persistent sessions): every project terminal's buffer is serialized with `@xterm/addon-serialize` (last 1000 lines, colors kept, no modes, no alternate screen) and stored by main in `%APPDATA%\s-terminal\scrollback\<tab id>.txt`: every minute if it printed something, and when the window closes (main asks the page with `app:closing` and waits up to 3 s for `app_close`). When the terminal starts again (lazily, when first shown) the output is written back, followed by a grey "Restored from the last session" line, then pushed into the scrollback with ED2 (`scrollOnEraseInDisplay`) so the shell starts on an empty screen (scroll up to see it). ConPTY flags stay 0: VS Code's `conptyInheritCursor` put the prompt and the screen out of step in a test (2026-12-05). Main only stores/serves tabs saved in the config; closing a tab or removing its project deletes the file, and startup prunes files of tabs that are gone. Settings → "Show each terminal's last output again after a restart" (default on); turning it off deletes every file. Ungrouped tabs are never kept.
- **Show/hide shortcut** (owner decision, 2026-12-05; like Windows Terminal's quake mode): a system-wide shortcut (default Ctrl+Alt+T; Settings → Window: Off, Ctrl+Alt+T, Ctrl+Alt+Space, Win+Alt+T, Win+`) brings the window forward from any app, or minimizes it when it is already in front. Registered from Rust with `tauri-plugin-global-shortcut` (the page gets no plugin permission; `app_set_hotkey` accepts only that list). If another app owns the shortcut, Settings says so.
- **Find in terminal** (owner decision, 2026-12-05; from VS Code): Ctrl+F in a terminal opens a find widget at its top right (`@xterm/addon-search`, all matches highlighted, up to 1000). It searches as you type from the newest output up; Enter = previous (up), Shift+Enter = next (down), Alt+C / Alt+W / Alt+R toggle match case / whole word / regex, Escape closes it (only while the widget has focus, so Escape still reaches Claude Code). A single-line selection becomes the query.
- **Drag a path into a terminal** (owner decision, 2026-12-05; from VS Code): drag a file or folder from the file tree, or files from Windows Explorer (owner decision, 2026-12-06), onto a terminal to type its absolute path there (pasted, never run; several paths separated by spaces). Quoted only when needed for that tab's shell: PowerShell `'...'` (`'` doubled), cmd `"..."`, WSL converted to `/mnt/<drive>/...` and single-quoted. Tauri's drag-drop handler stays off (the sidebar needs HTML5 drag and drop), so the page gets Explorer's files as `File` objects without paths and hands them to main with WebView2's `chrome.webview.postMessageWithAdditionalObjects`; main (`file_drop.rs`) reads each `ICoreWebView2File`'s path and sends the paths back (event `drop:paths`).
- **File links in terminal output** (owner decision, 2026-12-05; from VS Code): Ctrl+click a file path in a terminal (e.g. Claude Code's `Update(src/app.ts)`, `src\app.ts:42:7`, `C:\x\app.ts(12,5)`, `app.ts#L12`) to open it as a file tab, at that line/column if given. Relative paths resolve from the terminal's last reported folder; soft-wrapped lines count as one line. Only existing files inside a sidebar project become links (checked with `fs.listDir`, so no new IPC); paths with spaces are not detected. URLs keep their own handler.
- **Quick Open** (owner decision, 2026-12-06; VS Code's Ctrl+P): Ctrl+P (taken from the terminal, like VS Code; a shell's own Ctrl+P is lost) opens a box near the top: with nothing typed it lists every terminal (sidebar order) and project; typing fuzzy-matches (characters in order, word starts and runs score higher; spaces ignored, `/` = `\`) terminal titles (or their project's name), project names and the files of every sidebar project (top 8 / 5 / 50, file-name matches first). Files come from `fs_list_files` (project folder checked with `assert_in_project`): `git ls-files --cached --others --exclude-standard` (so git-ignored files are left out; deleted tracked files dropped), or a walk skipping `.git`/`node_modules` outside git; at most 20,000 per project. Lists are cached for the session and refreshed each time it opens. `>` searches snippets and `@` Claude sessions (see those features). ↑/↓ (Ctrl+N), PageUp/PageDown, Enter opens (terminal → activate, project → select, file → file tab), Esc closes. Names and paths only: no content search (a non-goal).
- **Snippets** (owner decision, 2026-12-08; like Windows Terminal's sendInput): saved text, e.g. `npm run dev` or a prompt for Claude. Typing `>` first in Quick Open lists the snippets of the active terminal's project, then the global ones (fuzzy match on the name, `/` kept as typed for Claude's /commands; then snippets whose text contains the query), plus "Edit snippets…" entries. Enter pastes the text into the active terminal with `term.paste` (bracketed paste, so Claude Code takes several lines as one paste); it is not run unless the snippet has Run ticked (then Enter follows after 80 ms). Nothing happens from a file or diff tab (the footer says to switch to a terminal). Global snippets: ☰ → "Snippets…" (`AppConfig.snippets`); a project's: right-click it → "Snippets…" (`Project.snippets`). The dialog edits a copy (Save / Cancel, asks before discarding); entries without text are dropped and a missing name becomes the text's first line. Limits (renderer and `config.rs`): 200 per list, name 100 chars, text 4000.
- **Keyboard shortcuts** (owner decision, 2026-12-06): ☰ → "Keyboard shortcuts" or Ctrl+Shift+/ (`Ctrl+?`, matched by key position so it works with the Thai layout; not F1, which PowerShell uses for command help) opens a dialog listing every shortcut by group (tabs and terminals, Claude Code, go to, in a terminal, find, files and git, Quick Open, the show/hide shortcut as set in Settings, mouse), with a filter box. The list lives in one place (`src/renderer/lib/shortcuts.ts`); tooltips and menu hints use its `KEYS`, so the help and the buttons say the same thing. When adding or changing a shortcut, update that file too, and match the key with `shortcutKey()` (`src/renderer/lib/keys.ts`), never `e.key` alone: with the Thai layout on, Ctrl+T reports `key` "ะ", so `shortcutKey` takes a Latin letter from `key` and falls back to the key's position (`code`).
- **App menu** (owner decision, 2026-12-04): the ☰ button at the top right opens a dropdown: "Settings…" (Ctrl+,), "Snippets…", "Keyboard shortcuts" (Ctrl+Shift+/), "Open logs folder" and "About s-terminal" (app version, "Created by Samrid Somboon" plus "Based on n-terminal, originally created by Atchari Wacheesat", runtime versions).
- **Terminal color schemes** (owner decision, 2026-12-06): Settings → Terminal colors picks one of Dark Modern (default, VS Code), Dark+ (VS Code), Campbell (Windows Terminal), One Half Dark, Solarized Dark, Dracula, Tokyo Night, with a preview (sample line + the 16 colors); the font preview uses it too. Colors only (`theme` = background, foreground, cursor, selection and the 16 ANSI colors), applied live to every terminal and to the terminal pane's background; cell widths, and so Thai, are not affected. Claude Code draws most of its UI in its own RGB colors, so mainly shell and tool output changes. Find highlights are blended onto the scheme's background (`searchDecorations`). Built in only (`src/renderer/lib/terminal-themes.ts`, ids also in `TERMINAL_THEMES` in `types.ts` and `config.rs`, which falls back to `dark-modern`); no importing, since a theme marketplace is a non-goal. The rest of the app (sidebar, dialogs, editor) stays dark. Sources and licenses: `THIRD_PARTY_NOTICES.md`.
- **Log file** (owner decision, 2026-12-07): the installed app has no console, so main (`applog.rs`) writes one line per event (local time, level, area) to `%APPDATA%\s-terminal\logs\s-terminal.log`, rotated at 1 MB with 3 older files (`s-terminal.1.log` newest). Logged: startup (app, Tauri, WebView2, Windows build), exit, panics, a terminal that fails to start, hook install and pipe errors, config save errors, notification and file-drop failures, and from the page (`app.log`, at most 50 lines per 10 s) uncaught errors / unhandled promise rejections and the WebGL → DOM fallback. Never file contents, prompts, terminal input/output or tokens. Use `applog::info/warn/error` instead of `eprintln!` (debug builds also print to stderr). The `--claude-hook` process never logs. ☰ → "Open logs folder" selects the file in Explorer.
- **Settings** (Phase 4, 2026-12-05): a dialog with font family (applied on Enter / leaving the field), font size (8–32 px), line height (0.8–2), a Thai preview line, default shell (new terminals only), renderer (`auto`/`webgl`/`dom`) and the bundled-conpty.dll switch (new terminals only), plus "Reset to defaults" (keeps the sidebar width). Changes apply live and are saved right away; main clamps the same ranges when loading. The status bar only shows what is in use (renderer, size, versions); the debug controls that used to sit there moved into this dialog.

### Keyboard shortcuts
The main ones; the full list (also shown in the app) is `src/renderer/lib/shortcuts.ts`.

| Key | Action |
|---|---|
| Ctrl+T | New tab in the current project |
| Ctrl+W | Close tab |
| Ctrl+Shift+T | Reopen the last closed tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+Shift+C / V, Ctrl+V | Copy / paste (right-click: copy the selection, else paste) |
| Ctrl+Shift+L | Open Claude here |
| Ctrl+Shift+J | Next terminal where Claude waits for you or finished |
| Ctrl+B | Toggle sidebar |
| Ctrl+= / Ctrl+- / Ctrl+0 | Bigger / smaller / default text (also Ctrl+wheel) |
| Ctrl+F | Find in terminal |
| Ctrl+Shift+Space | Quick Select: copy (or Shift: paste) a link, path, hash or number on screen |
| Ctrl+S | Save the open file |
| Ctrl+P | Quick Open: go to a terminal, project or file |
| Ctrl+, | Settings |
| Ctrl+Shift+/ | Keyboard shortcuts (the full list) |
| Ctrl+Up / Ctrl+Down | Previous / next command (at a prompt) |
| Ctrl+Alt+T (system-wide, configurable) | Show / hide s-terminal |

Ctrl+C must be sent to the PTY as SIGINT (it must not copy when there's no selection). Ctrl+V pastes the clipboard's text like Windows Terminal and VS Code (PSReadLine 2.4 binds only Shift+Insert to Paste, so a raw ^V did nothing in pwsh; found 2026-12-09); with no text in the clipboard it still sends ^V. Right-click copies the selection or pastes, unless the program tracks the mouse.

---

## 6. Phases

- **Phase 0 — Spike:** sparse-clone VS Code (§4.1), read the files in the table, and write a short summary in `docs/vscode-terminal-notes.md`. Then build one window, one xterm, one pwsh session using the same setup as VS Code. Pass the Thai tests in §4. **This is the gate.**
- **Phase 1 — Tabs:** multiple tabs, tab bar, rename, close, shortcuts.
- **Phase 2 — Projects:** sidebar, add project, grouping, open Claude here, saving/restoring projects and their terminals (incl. last cwd).
- **Phase 3 — Color:** colors for tabs and projects (pinning dropped).
- **Phase 4 — Polish:** settings UI, installer, app icon.

At the end of each phase: `npm run typecheck`, `npm run lint` and `npm test` pass, then send the user a short summary (in Thai) and **wait for approval** before the next phase.

---

## 7. Commands

```bash
npm install
npm run dev          # tauri dev (Vite + cargo run)
npm run typecheck
npm run lint
npm test             # vitest: the renderer's pure logic (src/**/*.test.ts, Node, no DOM/Tauri)
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets   # no warnings
npm run build        # tauri build -> src-tauri/target/release/bundle/nsis/
```

Runs on Windows (🖥) only. Use PowerShell syntax in every script.

---

## 8. Coding Conventions

- TypeScript strict; no `any` (use `unknown` and narrow)
- Function components and hooks only
- Unit tests sit next to the module (`foo.ts` → `foo.test.ts`, vitest). Test pure logic (parsing, quoting, paths, store actions); a test that touches `window.nterm` stubs it with `vi.stubGlobal`. No component/DOM tests for now
- One xterm instance per tab. Don't destroy it when switching tabs; hide it with CSS and call `fit()` when it becomes visible again
- On close: `term.dispose()` and kill the PTY every time (no zombie processes)
- On window close: kill every PTY before quitting
- Every string in the UI can be English; no i18n needed yet
- Ask and tell with `window.nterm.dialog.confirm` / `.alert` (a native Windows box from main, `dialog_message`), never `window.confirm` / `alert` / `prompt`: `tauri-plugin-dialog` replaces those with async versions the page has no permission to call, so nothing shows and `if (!confirm(...))` goes ahead as if OK was pressed (found 2026-12-07: closing an unsaved tab, removing a project or group, staging all on commit and Delete all skipped their question). ESLint (`no-restricted-properties` / `no-restricted-globals`) rejects them.
- Commit small; commit messages in English (conventional commits)

## 9. Things to avoid

- Don't use `child_process.spawn` in place of a PTY (Claude Code needs a real TTY)
- Don't hard-code a width table for Thai or add a custom unicode provider. VS Code doesn't need one; if we seem to need one, our setup is different from VS Code somewhere, so find that difference first
- Don't change xterm options away from VS Code's values without a failing test to justify it
- Don't commit `reference/vscode/` (put it in `.gitignore`)
- Don't add heavy dependencies (UI kits, Redux) without asking
- Don't touch files outside the project folder