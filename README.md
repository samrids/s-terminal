<img src="build/icon.svg" width="96" alt="">

# s-terminal

s-terminal by Samrid Somboon is based on [n-terminal](https://github.com/atchari/n-terminal), originally created by
Atchari Wacheesat. It started as the Tauri 2 (Rust) port of n-terminal (from upstream commit `91350a1`, 2026-12-04) and was
renamed s-terminal on 2026-12-05. It has its own app id (`dev.sterminal.app`) and config folder (`%APPDATA%\s-terminal`),
so it runs side by side with n-terminal. On first run it copies the config of an earlier build once, the first one it
finds: `%APPDATA%\n-terminal-tauri\config.json` (this app before the rename), then the Electron n-terminal's
`%APPDATA%\n-terminal\config.json`. It never writes to either file.


A Windows terminal built for working with [Claude Code](https://claude.com/claude-code), one that **renders Thai correctly**
(vowels above/below the line and tone marks never disappear or shift) and organizes terminals by project.

![Thai text rendered in s-terminal](docs/screenshots/phase0-t4-claude-paragraph.png)

## Why

Claude Code's UI (Ink) measures string widths itself. When a terminal counts the width of Thai combining marks differently,
the marks drift or vanish. Windows Terminal and VS Code's integrated terminal get this right; many other terminals don't.

s-terminal copies VS Code's terminal setup exactly (same `@xterm/xterm` and `node-pty` versions, same options, Unicode 11
widths, WebGL renderer with DOM fallback, ConPTY handling) and builds a project-oriented UI around it.
See [`docs/vscode-terminal-notes.md`](docs/vscode-terminal-notes.md) and [`docs/thai-test-results.md`](docs/thai-test-results.md).

## Features

- **Thai that renders like VS Code**: verified side by side with Claude Code input, long replies, cursor movement, backspace and resize.
- **Projects in a sidebar**: each project is a folder with its own terminals. Projects, terminals (title, last folder, shell)
  and colors are saved and come back on restart; restored shells start lazily when first shown.
- **Project groups**: create named, colored groups and drag projects into them.
- **Colors**: color projects, groups and individual tabs. A project's color is its
  [Peacock](https://marketplace.visualstudio.com/items?itemName=johnpapa.vscode-peacock) color (`peacock.color` in
  `.vscode/settings.json`), so it matches the project's VS Code window.
- **Open Claude here**: one click (or `Ctrl+Shift+L`) opens a terminal in the project folder and runs `claude`.
- **Remembers where you were**: the shell reports its folder on every prompt, so a terminal that `cd`s into `frontend/` reopens there.
- **Files**: browse a project's working tree and open files in tabs for quick edits (e.g. `.env`), with live reload when a
  file changes on disk.
- **Source control**: branch, ahead/behind, stage/unstage, commit, fetch/pull/push and side-by-side diffs per project (uses the `git` CLI).
- **See what Claude is editing** (like Copilot in VS Code): the terminal's tab shows the file Claude is editing right now,
  the sidebar lists the files it changed in that terminal, and the file tree marks them. Click a file to see what Claude
  changed (the file before Claude's first edit of it vs. now). This uses a Claude Code hook that the app adds to
  `~/.claude/settings.json` on start (a backup is kept as `settings.json.s-terminal.bak`; entries of the old n-terminal-tauri build are replaced); the hook does nothing
  when Claude runs outside the app.
- **Claude status and notifications**: every terminal tab (and its project in the sidebar) shows whether Claude is
  working (spinner), **waiting for you** (amber: a permission prompt or a question) or finished (✓). When that happens
  in a terminal you aren't looking at, a Windows notification pops up; click it to jump there.
- **Claude inbox**: the tray button at the top right lists every terminal running Claude (waiting for you, finished,
  working), with a badge counting what needs you; `Ctrl+Shift+J` jumps to the next one, longest waiting first.
- **Claude's context per terminal**: the sidebar and the Claude inbox show how full each terminal's Claude context is
  (e.g. `62%`, amber from 70 %, red from 85 %; the tab shows it from 50 %), so you know when to `/compact`. Read from
  the end of Claude Code's own transcript; only the numbers reach the UI.
- **What Claude is doing**: while Claude works, a line under the terminal in the sidebar (and in the Claude inbox)
  shows the running step, e.g. `Bash · Run the tests`, `Edit · App.tsx` or `Thinking…`, read from the same transcript
  (tool names and short descriptions only, never commands or output).
- **Claude resumes after a restart**: a project terminal that was still running Claude when s-terminal closed runs
  `claude --resume <session>` when it opens again, so the conversation carries on (Settings can turn this off).
- **Command marks** (like VS Code): a dot next to every command shows whether it succeeded or failed; click it to copy
  the command or its output, and use `Ctrl+↑` / `Ctrl+↓` to jump between commands.
- **Show/hide from anywhere**: `Ctrl+Alt+T` (changeable in Settings) brings s-terminal to the front from any app, or
  minimizes it.
- **Output survives a restart** (like VS Code): project terminals show their last 1000 lines again when s-terminal
  opens (scroll up to see it). Turn it off in Settings (that also deletes what was kept).
- **Progress on tabs**: programs that report progress with OSC 9;4 (e.g. winget) draw a bar on their tab.
- **Settings** (☰ → Settings…, `Ctrl+,`): font, font size, line height, default shell, renderer and ConPTY, applied live.

## Requirements

- Windows 10 (build 18309+) or Windows 11
- [Node.js](https://nodejs.org/) 22.12 or newer and [Rust](https://rustup.rs/) (stable, MSVC) with the Visual Studio C++ Build Tools (for building from source)
- [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) (built into Windows 11 and current Windows 10)
- [Git](https://git-scm.com/) on `PATH` (for the Source Control section)
- Optional: [PowerShell 7](https://github.com/PowerShell/PowerShell) (`pwsh`); Windows PowerShell 5.1 is used when it isn't installed
- Optional: [Claude Code](https://claude.com/claude-code) (`claude`) for the "Open Claude here" button

This is the Tauri 2 port: the backend is Rust (`src-tauri/`), the UI (React, xterm.js, CodeMirror) is unchanged. The `node-pty` npm package is installed only for the `conpty.dll` / `OpenConsole.exe` it ships (the same build VS Code uses); `scripts/copy-conpty.cjs` copies them next to the app.

## Getting started

```powershell
cd s-terminal
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run dev` | Run in development mode (Vite hot reload + `cargo run`) |
| `npm run typecheck` | TypeScript checks (renderer + shared) |
| `npm run lint` | ESLint |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Rust unit tests |
| `npm run build` | Build and package an NSIS installer into `src-tauri/target/release/bundle/nsis/` |
| `npm run icon` | Regenerate `src-tauri/icons/` from `build/icon.png` (see [App icon](#app-icon)) |

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl+T` | New terminal in the current project |
| `Ctrl+W` | Close tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste |
| `Ctrl+Shift+L` | Open Claude here |
| `Ctrl+Shift+J` | Next terminal where Claude waits for you or finished |
| `Ctrl+B` | Toggle the sidebar |
| `Ctrl+S` | Save the open file |
| `Ctrl+F` | Find in terminal |
| `Ctrl+,` | Settings |
| `Ctrl+↑` / `Ctrl+↓` | Previous / next command |
| `Ctrl+Alt+T` (anywhere in Windows) | Show / hide s-terminal (changeable in Settings) |

`Ctrl+C` is sent to the shell as an interrupt (it does not copy).

## Project layout

```
src-tauri/    Rust backend: window, PTYs (ConPTY), config, files, git
src/
  renderer/lib/tauri-api.ts  window.nterm: the typed API the renderer may use (Tauri commands)
  renderer/   React UI: sidebar, tab bar, terminals (xterm.js), file editor and diffs (CodeMirror)
  shared/     Types shared by main and renderer
build/        App icons
docs/         Design notes and Thai rendering test results
scripts/      Icon generator
```

The renderer runs with `contextIsolation`, `sandbox` and no Node integration; file and git access is limited to the
project folders shown in the sidebar. Settings and projects are stored in `%APPDATA%\s-terminal\config.json`.

`AGENTS.md` holds the design rules and decisions used while building this project with coding agents.

## App icon

`build/icon.svg` (48 px and up) and `build/icon-small.svg` (16–32 px) are the sources: the Thai letter ส ("s") with
ไม้หันอากาศ sitting where it belongs, a prompt chevron and a cursor. They use the Leelawadee UI font, so render them on
Windows (e.g. with headless Edge) to `build/icon.png` (1024 px), run `npm run icon`, then put the small variant into
`src-tauri/icons/32x32.png` and into the 16/20/24/32 px frames of `build/icon.ico` and `src-tauri/icons/icon.ico`.

## ภาษาไทย

s-terminal คือเทอร์มินัลบน Windows สำหรับใช้งาน Claude Code ที่แสดง**สระบน สระล่าง และวรรณยุกต์ภาษาไทยได้ถูกต้อง**
(ตั้งค่า xterm.js แบบเดียวกับ terminal ใน VS Code) จัดแท็บตามโฟลเดอร์โปรเจกต์ จัดกลุ่มโปรเจกต์ได้ ใส่สีได้
และจำโปรเจกต์กับเทอร์มินัลไว้ให้เมื่อเปิดใหม่

## Credits

Created by **Samrid Somboon**.

Based on [n-terminal](https://github.com/atchari/n-terminal), originally created by **Atchari Wacheesat**.

Terminal setup adapted from [Visual Studio Code](https://github.com/microsoft/vscode) (MIT); see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Built with [Tauri](https://tauri.app/),
[xterm.js](https://xtermjs.org/), [node-pty](https://github.com/microsoft/node-pty), [React](https://react.dev/),
[Zustand](https://github.com/pmndrs/zustand) and [CodeMirror](https://codemirror.net/).

## License

[MIT](LICENSE) © 2026 Samrid Somboon; n-terminal © 2026 Atchari Wacheesat
