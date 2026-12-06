<img src="build/icon.svg" width="96" alt="">

# s-terminal

A Windows terminal built for working with [Claude Code](https://claude.com/claude-code). It **renders Thai correctly**
(vowels above and below the line and tone marks never disappear or shift), keeps your terminals organized by project, and
shows what Claude is doing in every terminal at a glance.

![s-terminal: projects in the sidebar, Claude's status and context usage per terminal, Thai text in Claude Code](docs/screenshots/s-terminal.png)

> s-terminal is based on [n-terminal](https://github.com/atchari/n-terminal), originally created by Atchari Wacheesat.
> It started as a Tauri 2 (Rust) port of n-terminal and has grown its own features since.

## Why

Claude Code's UI (Ink) measures the width of text itself. When a terminal counts the width of Thai combining marks
differently, the marks drift to the wrong cell or vanish. Windows Terminal and VS Code's integrated terminal get this
right; many other terminals don't.

s-terminal copies VS Code's terminal setup exactly: the same `@xterm/xterm` version and options, Unicode 11 widths, the
WebGL renderer with a DOM fallback, and the same `conpty.dll` / `OpenConsole.exe` build. Around that it adds a UI made
for running several Claude sessions across several projects. Details: [`docs/vscode-terminal-notes.md`](docs/vscode-terminal-notes.md)
and [`docs/thai-test-results.md`](docs/thai-test-results.md).

![A long Thai reply from Claude Code, every vowel and tone mark in place](docs/screenshots/phase0-t4-claude-paragraph.png)

## Features

### Claude Code

- **Status per terminal**: every tab, its sidebar row and its project show whether Claude is working (spinner),
  **waiting for you** (amber: a permission prompt or a question) or finished (✓).
- **What Claude is doing**: a line under the terminal in the sidebar shows the current step, e.g. `Bash · Run the tests`,
  `Edit · App.tsx` or `Thinking…`.
- **Notifications**: when Claude needs you or finishes in a terminal you aren't looking at, a Windows notification pops
  up and the taskbar flashes. Click the notification to jump to that terminal.
- **Claude inbox**: the tray button at the top right lists every terminal running Claude (waiting, finished, working).
  `Ctrl+Shift+J` jumps to the next one that needs you, longest waiting first.
- **Context usage**: see how full each session's context is (e.g. `62%`; amber from 70 %, red from 85 %), so you know
  when to `/compact`.
- **See what Claude changed**: the tab shows the file Claude is editing right now, the sidebar lists the files it changed
  in this turn (including files changed through shell commands), and a click opens a side-by-side diff of "before
  Claude's first edit → now".
- **Resume after a restart**: a terminal that was still running Claude when s-terminal closed runs
  `claude --resume <session>` when it opens again, so the conversation carries on.
- **Open Claude here**: one click (or `Ctrl+Shift+L`) opens a terminal in the project folder and runs `claude`.

### Projects and terminals

- **Projects in a sidebar**: each project is a folder with its own terminals. Projects, terminals (title, last folder,
  shell) and colors come back on restart; shells start lazily when first shown.
- **Groups and colors**: put projects in named, colored groups (drag and drop) and color projects and tabs. A project's
  color is its [Peacock](https://marketplace.visualstudio.com/items?itemName=johnpapa.vscode-peacock) color, so it
  matches the project's VS Code window.
- **Remembers where you were**: a terminal that `cd`s into `frontend/` reopens there.
- **Output survives a restart**: each project terminal shows its last 1000 lines again when s-terminal opens.
- **Command marks** (like VS Code): a dot next to every command shows whether it succeeded or failed; click it to copy
  the command or its output. `Ctrl+↑` / `Ctrl+↓` jump between commands.
- **Quick Open** (`Ctrl+P`, like VS Code): type a few letters to jump to any terminal, project or file in your
  projects (fuzzy, by name and folder; git-ignored files are left out).
- **Find** in the terminal (`Ctrl+F`), **Ctrl+click file paths** in the output to open them (at the right line), and
  **drag files** from the file tree or Windows Explorer onto a terminal to type their paths.
- **Color schemes**: Dark Modern, Dark+, Campbell, One Half Dark, Solarized Dark, Dracula or Tokyo Night (Settings →
  Terminal colors), applied live.
- **Show/hide from anywhere**: `Ctrl+Alt+T` (changeable) brings s-terminal to the front from any app, or minimizes it.
- **Handy tab and window basics**: drag tabs to reorder them, `Ctrl+Shift+T` reopens the tab you just closed (and
  resumes its Claude session), `Ctrl+=` / `Ctrl+-` / `Ctrl+0` or `Ctrl+wheel` change the text size, and the window
  opens where you left it.
- **Progress on tabs**: programs that report progress with OSC 9;4 (e.g. winget) draw a bar on their tab.

### Files and git

- **File tree and quick edits**: browse a project's files and open them in tabs (e.g. to edit `.env`). Open files follow
  changes on disk live.
- **Source control**: branch, ahead/behind, stage/unstage, commit, fetch/pull/push and side-by-side diffs, using the
  `git` CLI. Every project header shows whether there is something to push or pull.

## How the Claude Code integration works

To know what Claude is doing, s-terminal adds a few hooks to
Claude Code's user settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`) when it starts:

- The hooks run `s-terminal.exe --claude-hook`. Inside s-terminal they pass a small message to the app over a local
  named pipe (event name, tool name, file path, Claude's session id; never your prompts or file contents). When Claude
  runs anywhere else (another terminal, VS Code) the hook exits at once and does nothing.
- Your other settings and your own hooks are kept. The first time it changes the file, s-terminal saves a backup next to
  it as `settings.json.s-terminal.bak`.
- The context usage and the current step are read from the end of Claude Code's own transcript files on your machine.
  Only numbers, tool names and short descriptions reach the UI.
- s-terminal has no telemetry and sends nothing over the network itself. The only network traffic it starts is git:
  the fetch/pull/push you click, and a background `git fetch` every few minutes for repositories that have an upstream.

To remove the hooks, delete the entries whose command contains `--claude-hook` from `settings.json` (or restore the
backup). Uninstalling s-terminal does not remove them, but they do nothing once the app is gone.

## Install

Download `s-terminal_<version>_x64-setup.exe` from the [latest release](https://github.com/samrids/s-terminal/releases/latest)
and run it, or build it from source (below). The installer needs no admin rights: it puts s-terminal in
`%LOCALAPPDATA%\s-terminal` and adds a Start menu shortcut (needed for notifications to show the app's name).

The installer is not code-signed yet, so Windows SmartScreen may warn "Windows protected your PC". Choose
**More info → Run anyway**, or build it yourself.

Settings, projects and kept terminal output are stored in `%APPDATA%\s-terminal`. Coming from n-terminal? On first run
s-terminal copies n-terminal's config once (it never writes to it), so your projects carry over, and both apps can be
installed side by side.

### Requirements

- Windows 10 (build 18309 or later) or Windows 11
- [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) (built into Windows 11 and current Windows 10)
- [Git](https://git-scm.com/) on `PATH`, for the source control features
- Optional: [PowerShell 7](https://github.com/PowerShell/PowerShell) (`pwsh`); Windows PowerShell 5.1 is used when it
  isn't installed. `cmd` and WSL also work.
- Optional: [Claude Code](https://claude.com/claude-code) (`claude`)

## Build from source

You need [Node.js](https://nodejs.org/) 22.12 or newer, [Rust](https://rustup.rs/) (stable, MSVC toolchain) and the
Visual Studio C++ Build Tools.

```powershell
git clone https://github.com/samrids/s-terminal.git
cd s-terminal
npm install
npm run dev      # run in development mode
npm run build    # installer in src-tauri\target\release\bundle\nsis\
```

| Command | What it does |
|---|---|
| `npm run dev` | Development mode (Vite hot reload + `cargo run`) |
| `npm run build` | Build the NSIS installer |
| `npm run typecheck` | TypeScript checks |
| `npm run lint` | ESLint |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Rust unit tests |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets` | Rust lints (needs `rustup component add clippy`) |
| `npm run icon` | Regenerate `src-tauri/icons/` from `build/icon.png` |

The `node-pty` npm package is installed only for the `conpty.dll` / `OpenConsole.exe` it ships (the build VS Code uses);
`scripts/copy-conpty.cjs` copies them into `src-tauri/conpty/`. node-pty itself is never loaded: the PTY code is
s-terminal's own Rust ConPTY wrapper.

Only one s-terminal runs at a time: if the installed app is open, `npm run dev` hands over to it and exits.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl+T` | New terminal in the current project |
| `Ctrl+W` | Close tab |
| `Ctrl+Shift+T` | Reopen the last closed tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy / paste |
| `Ctrl+Shift+L` | Open Claude here |
| `Ctrl+Shift+J` | Next terminal where Claude waits for you or finished |
| `Ctrl+B` | Toggle the sidebar |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Bigger / smaller / default text (also `Ctrl+wheel` over a terminal) |
| `Ctrl+S` | Save the open file |
| `Ctrl+F` | Find in terminal |
| `Ctrl+P` | Quick Open: go to a terminal, project or file |
| `Ctrl+,` | Settings |
| `Ctrl+Shift+/` | Keyboard shortcuts: the full list (also in the ☰ menu) |
| `Ctrl+↑` / `Ctrl+↓` | Previous / next command |
| `Ctrl+Alt+T` (anywhere in Windows) | Show / hide s-terminal (changeable in Settings) |

`Ctrl+C` is sent to the shell as an interrupt; it copies only when text is selected.

## Project layout

```
src-tauri/            Rust backend: window, ConPTY sessions, config, files, git, Claude Code hook
src/
  renderer/           React UI: sidebar, tab bar, terminals (xterm.js), file editor and diffs (CodeMirror)
  renderer/lib/tauri-api.ts   window.nterm: the only API the UI may use
  shared/             Types shared by the backend and the UI
build/                App icon sources
docs/                 VS Code terminal notes and Thai rendering test results
scripts/              Build helper that copies the ConPTY files
```

The UI gets no Tauri plugin APIs: it can call only s-terminal's own commands, and the backend validates every payload.
File and git access is limited to the project folders in the sidebar.

[`AGENTS.md`](AGENTS.md) holds the design rules and decisions used while building s-terminal with coding agents.

## ภาษาไทย

s-terminal คือเทอร์มินัลบน Windows สำหรับทำงานกับ Claude Code ที่แสดง**สระบน สระล่าง และวรรณยุกต์ภาษาไทยได้ถูกต้อง**
เพราะตั้งค่า xterm.js แบบเดียวกับ terminal ใน VS Code

- จัดเทอร์มินัลตามโฟลเดอร์โปรเจกต์ จัดกลุ่มและใส่สีได้ และจำทุกอย่างไว้เมื่อเปิดใหม่
- เห็นสถานะของ Claude ในทุกเทอร์มินัล ว่ากำลังทำงาน รอเราตอบ หรือเสร็จแล้ว และเห็นว่ากำลังทำขั้นไหนอยู่
- แจ้งเตือนบน Windows เมื่อ Claude ต้องการเราหรือทำงานเสร็จ
- ดูได้ว่า Claude แก้ไฟล์ไหนไปบ้างและแก้อะไร
- ใช้ context ไปกี่เปอร์เซ็นต์แล้ว
- ปิดแอปแล้วเปิดใหม่ Claude ทำงานต่อจากเดิมได้
- มีแผง git และเปิดแก้ไฟล์แบบเร็วๆ ในแอปได้

## Credits

Created by **Samrid Somboon**.

Based on [n-terminal](https://github.com/atchari/n-terminal), originally created by **Atchari Wacheesat**.

Terminal setup adapted from [Visual Studio Code](https://github.com/microsoft/vscode) (MIT); see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). Built with [Tauri](https://tauri.app/),
[xterm.js](https://xtermjs.org/), [React](https://react.dev/), [Zustand](https://github.com/pmndrs/zustand) and
[CodeMirror](https://codemirror.net/).

## License

[MIT](LICENSE) © 2026 Samrid Somboon; n-terminal © 2026 Atchari Wacheesat
