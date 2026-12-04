# VS Code terminal notes (Phase 0)

Reference: `microsoft/vscode` tag **1.148.0** (commit `661626d0`), the same version installed on the dev machine
(`code --version` → 1.148.0). Sparse checkout in `reference/vscode/` (gitignored).

## Versions (package.json @ 1.148.0)

| Package | VS Code range | n-terminal (pinned exact) |
|---|---|---|
| `@xterm/xterm` | `^6.1.0-beta.337` | `6.1.0-beta.337` |
| `@xterm/addon-unicode11` | `^0.10.0-beta.331` | `0.10.0-beta.331` |
| `@xterm/addon-webgl` | `^0.20.0-beta.330` | `0.20.0-beta.330` |
| `@xterm/addon-search` | `^0.17.0-beta.331` | `0.17.0-beta.331` |
| `node-pty` | `^1.2.0-beta.18` | `1.2.0-beta.18` |
| `@xterm/addon-fit` | not used by VS Code | `0.12.0-beta.333` (peer `^6.1.0-beta.337`) |
| `@xterm/addon-web-links` | not used (VS Code has its own link detection) | `0.13.0-beta.331` (peer `^6.1.0-beta.337`) |

We pin the lower bound of VS Code's ranges so we get exactly what VS Code 1.148.0 resolved against, not newer betas.

node-pty 1.2.0-beta.18 ships N-API prebuilds for win32-x64, so **no native rebuild for Electron is needed** (and VS Build
Tools are not installed on this machine). The `node-gyp rebuild` install script is denied via `allowScripts` in
package.json. The prebuild folder also contains `conpty/conpty.dll` + `OpenConsole.exe` **v1.25.260303002** — the same
version VS Code's setting description names.

## xtermTerminal.ts — `new Terminal({...})`

Values that matter (with VS Code defaults resolved):

| Option | Value |
|---|---|
| `allowProposedApi` | `true` |
| `fontFamily` | editor font → `Consolas, 'Courier New', monospace` on Windows |
| `fontSize` | 14 |
| `lineHeight` | `DEFAULT_LINE_HEIGHT` = `1` (1.1 on Linux only) |
| `letterSpacing` | 0 |
| `fontWeight` / `fontWeightBold` | `normal` / `bold` |
| `drawBoldTextInBrightColors` | true |
| `minimumContrastRatio` | 4.5 |
| `tabStopWidth` | 8 |
| `cursorBlink` / `cursorStyle` / `cursorInactiveStyle` / `cursorWidth` | false / block / outline / 1 |
| `fastScrollSensitivity` / `scrollSensitivity` | 5 / 1 |
| `scrollOnEraseInDisplay` | true |
| `rescaleOverlappingGlyphs` | `true` (`terminal.integrated.rescaleOverlappingGlyphs`) |
| `vtExtensions` | `{ kittyKeyboard: true, win32InputMode: false }` |
| `allowTransparency` | `enableImages` → false |
| `windowOptions` | `getWinSizePixels`, `getCellSizePixels`, `getWinSizeChars` all true |
| `scrollback` | 1000 (n-terminal uses 10000 per AGENTS.md; no rendering impact) |

- `_updateUnicodeVersion()`: if setting is `'11'` (default), load `Unicode11Addon`, then set
  `raw.unicode.activeVersion = '11'`. **No graphemes addon.**
- `_enableWebglRenderer()`: `new WebglAddon({ customGlyphs })` (customGlyphs default true), call
  `ensureCanvasFontLeadingWhitespaceFix(window)`, `loadAddon` inside try/catch. On throw → set static
  `_suggestedRendererType = 'dom'` (so later terminals in `auto` skip WebGL) and dispose. `onContextLoss` → dispose
  (falls back to DOM). After load/dispose, refresh dimensions because cell size differs between renderers.
- `_shouldLoadWebgl()`: `(gpuAcceleration === 'auto' && _suggestedRendererType === undefined) || gpuAcceleration === 'on'`.
- `terminalFontRendering.ts` / `ensureCanvasFontLeadingWhitespaceFix`: patches the canvas `font` setter to strip
  leading whitespace — a Chromium bug otherwise makes the canvas fall back to `10px sans-serif`. Copied verbatim.

## terminalInstance.ts — `onProcessReady`

```ts
if (processTraits?.windowsPty?.backend === 'conpty') {
  xterm.raw.parser.registerCsiHandler({ final: 'c' }, params => {
    if (params.length === 0 || params.length === 1 && params[0] === 0) {
      this._handleOnData('\x1b[?61;4c'); return true;
    }
    return false;
  });
}
xterm.raw.options.windowsPty = processTraits.windowsPty;     // { backend: 'conpty', buildNumber }
xterm.raw.options.reflowCursorLine = backend === 'conpty' && windowsUseConptyDll;
```

## terminalProcess.ts — node-pty

```ts
const useConpty = process.platform === 'win32' && getWindowsBuildNumberSync() >= 18309;
const useConptyDll = useConpty && windowsUseConptyDll;   // setting default: TRUE in 1.148
spawn(executable, args, { name: basename(executable), cwd, env, cols, rows,
  useConpty, useConptyDll, conptyInheritCursor: useConpty && !!initialText });
```

- **`terminal.integrated.windowsUseConptyDll` defaults to `true`** — VS Code uses node-pty's bundled conpty.dll /
  OpenConsole.exe (v1.25.260303002), not the inbox ConPTY in Windows. This is likely a big part of why Thai is correct
  in VS Code: the width/grapheme handling lives in ConPTY, and the bundled one is much newer than the inbox one.
  n-terminal defaults to the same, with a `useConptyDll` setting/toggle for debugging.
- `setParentWindow(hwndBuffer)` right after spawn when using conpty.dll (dialogs appear in front of the app).
- Kill/spawn throttle: ≥250 ms between kill/spawn (+50 ms spacing) — **skipped when using conpty.dll**.
- Shutdown: queue exit; actual `kill()` after 250 ms with no data (`DataFlushTimeout`), max 5000 ms.
- Flow control: pause pty above 100 000 unacked chars, resume below 5 000; renderer acks in 5 000-char chunks after
  xterm has processed the data (`write(data, callback)`).
- Data batching: `TerminalDataBufferer` default throttle **5 ms** (we use 5 ms too).
- `windowsPty` reported = `{ backend: 'conpty', buildNumber }`.

## terminalEnvironment.ts — env

`TERM_PROGRAM=vscode`, `TERM_PROGRAM_VERSION`, `COLORTERM=truecolor`, and `LANG=<locale>.UTF-8` when `LANG` is
missing or not UTF-8 (`detectLocale: auto`). n-terminal does the same but sets `TERM_PROGRAM=n-terminal` so tools don't
try to connect to a VS Code IDE integration. **If T7 shows a difference vs VS Code, this is the first env var to try.**

## Not copied (intentionally)

VS Code's DI/services, shell integration, decorations, ligatures/image/clipboard/serialize/progress addons,
smooth scrolling, and its own dimension computation (we use `@xterm/addon-fit`, which computes the same cell-based
size from the renderer's cell dimensions).
