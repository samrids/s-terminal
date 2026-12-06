# Third-Party Notices

s-terminal includes code adapted from the following projects.

## Visual Studio Code

- Source: https://github.com/microsoft/vscode (tag `1.148.0`, commit `661626d0e72f97806550790a98fb87116c9db825`)
- Used in:
  - `src/renderer/lib/xterm-setup.ts` — terminal options, unicode setup, WebGL enable/fallback/context-loss handling, DA1 response, `windowsPty`/`reflowCursorLine` setup
    (from `src/vs/workbench/contrib/terminal/browser/xterm/xtermTerminal.ts`, `src/vs/workbench/contrib/terminal/browser/terminalInstance.ts`)
  - `src/renderer/lib/terminal-font-rendering.ts` — `ensureCanvasFontLeadingWhitespaceFix`
    (from `src/vs/workbench/contrib/terminal/browser/xterm/terminalFontRendering.ts`)
  - `src-tauri/src/pty.rs`, `src-tauri/src/shell.rs` (ported from the former `src/main/pty-manager.ts`) — spawn options, kill/spawn throttle, data flush before kill, flow-control constants, env keys
    (from `src/vs/platform/terminal/node/terminalProcess.ts`, `src/vs/platform/terminal/common/terminalDataBuffering.ts`,
    `src/vs/workbench/contrib/terminal/common/terminalEnvironment.ts`)
  - `src-tauri/src/shell.rs` (PowerShell prompt hook) and `src/renderer/lib/command-marks.ts` — the OSC 633 shell
    integration protocol, value escaping and the prompt / `PSConsoleHostReadLine` wrapping approach
    (from `src/vs/workbench/contrib/terminal/common/scripts/shellIntegration.ps1` and the command decorations of
    `src/vs/workbench/contrib/terminal/browser/xterm/decorationAddon.ts`)

```
MIT License

Copyright (c) 2015 - present Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## node-pty and Windows Terminal (ConPTY)

- Sources: https://github.com/microsoft/node-pty (`1.2.0-beta.18`) and https://github.com/microsoft/terminal
- Used in:
  - `src-tauri/src/conpty.rs` — how the pseudoconsole is created, attached to the child process and closed, and how the bundled conpty.dll is loaded (from node-pty `src/win/conpty.cc`)
  - `conpty.dll` and `OpenConsole.exe` (from Windows Terminal, as shipped in the node-pty npm package) are bundled with the app unchanged

Both are MIT-licensed, Copyright (c) Microsoft Corporation; the license text is the same as above.

## Terminal color schemes

`src/renderer/lib/terminal-themes.ts` holds the color values (no code) of these schemes:

- Dark Modern / Dark+ — Visual Studio Code's default terminal colors (MIT, see above)
- Campbell, One Half Dark — as shipped in Windows Terminal (https://github.com/microsoft/terminal, MIT, Copyright (c) Microsoft Corporation); One Half by Son A. Pham (https://github.com/sonph/onehalf, MIT)
- Solarized Dark — Ethan Schoonover (https://ethanschoonover.com/solarized, MIT); bright black changed to base01 so dark-grey text stays readable
- Dracula — Dracula Theme (https://draculatheme.com, MIT)
- Tokyo Night — enkia / folke (https://github.com/folke/tokyonight.nvim, Apache-2.0)
