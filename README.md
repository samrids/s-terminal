# n-terminal-tauri

The Tauri 2 (Rust) port of [n-terminal](https://github.com/atchari/n-terminal) by Atchari Wacheesat, kept as a separate
project. It was ported from upstream commit `91350a1` (2026-12-04). It has its own app id (`dev.nterminal.tauri`) and
config folder (`%APPDATA%\n-terminal-tauri`), so it runs side by side with the Electron n-terminal. On first run it copies
the projects from the Electron config (`%APPDATA%\n-terminal\config.json`) once and never writes to that file.


A Windows terminal built for working with [Claude Code](https://claude.com/claude-code), one that **renders Thai correctly**
(vowels above/below the line and tone marks never disappear or shift) and organizes terminals by project.

![Thai text rendered in n-terminal](docs/screenshots/phase0-t4-claude-paragraph.png)

## Why

Claude Code's UI (Ink) measures string widths itself. When a terminal counts the width of Thai combining marks differently,
the marks drift or vanish. Windows Terminal and VS Code's integrated terminal get this right; many other terminals don't.

n-terminal copies VS Code's terminal setup exactly (same `@xterm/xterm` and `node-pty` versions, same options, Unicode 11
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
  `~/.claude/settings.json` on start (a backup is kept as `settings.json.n-terminal-tauri.bak`); the hook does nothing
  when Claude runs outside the app.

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
cd n-terminal-tauri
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
| `npm run icon` | Regenerate `src-tauri/icons/` from `build/icon.png` |

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl+T` | New terminal in the current project |
| `Ctrl+W` | Close tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste |
| `Ctrl+Shift+L` | Open Claude here |
| `Ctrl+B` | Toggle the sidebar |
| `Ctrl+S` | Save the open file |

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
project folders shown in the sidebar. Settings and projects are stored in `%APPDATA%\n-terminal-tauri\config.json`.

`AGENTS.md` holds the design rules and decisions used while building this project with coding agents.

## ภาษาไทย

n-terminal คือเทอร์มินัลบน Windows สำหรับใช้งาน Claude Code ที่แสดง**สระบน สระล่าง และวรรณยุกต์ภาษาไทยได้ถูกต้อง**
(ตั้งค่า xterm.js แบบเดียวกับ terminal ใน VS Code) จัดแท็บตามโฟลเดอร์โปรเจกต์ จัดกลุ่มโปรเจกต์ได้ ใส่สีได้
และจำโปรเจกต์กับเทอร์มินัลไว้ให้เมื่อเปิดใหม่

## Credits

Created by **Atchari Wacheesat**.

Terminal setup adapted from [Visual Studio Code](https://github.com/microsoft/vscode) (MIT); see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Built with [Electron](https://www.electronjs.org/),
[xterm.js](https://xtermjs.org/), [node-pty](https://github.com/microsoft/node-pty), [React](https://react.dev/),
[Zustand](https://github.com/pmndrs/zustand) and [CodeMirror](https://codemirror.net/).

## License

[MIT](LICENSE) © 2026 Atchari Wacheesat
