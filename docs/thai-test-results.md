# Thai test results (Phase 0)

## Environment

| Item | Value |
|---|---|
| Date | 2026-12-03 |
| Windows build | 26300 |
| Electron | 45.6.0 |
| `@xterm/xterm` | 6.1.0-beta.337 |
| `@xterm/addon-unicode11` | 0.10.0-beta.331 (active unicode version `11`) |
| `@xterm/addon-webgl` | 0.20.0-beta.330 |
| `node-pty` | 1.2.0-beta.18 (N-API prebuild) |
| ConPTY | bundled conpty.dll 1.25.260303002 (`useConptyDll: true`, same as VS Code default) |
| Renderer in use | WebGL (`auto`); DOM fallback also verified |
| Shell | Windows PowerShell 5.1 (pwsh 7 not installed → automatic fallback) |
| Font | `Consolas, 'Courier New', monospace` 14px, lineHeight 1, Thai via Windows font fallback |
| Compared against | VS Code 1.148.0 |

All xterm options are VS Code's values; nothing has been changed away from them.

## Results

**Phase 0 gate: passed** (T1–T6 pass, T7 waived by the owner).

| # | Case | Result | Notes |
|---|---|---|---|
| T1 | Type `ที่บ้านทำตัวไม่ถูก` in Claude Code | ✅ Noom | Marks on their base consonants, no gaps ([screenshot](screenshots/phase0-t1-claude-input.png)) |
| T2 | `ทำงาน ดำน้ำ` + ← → | ✅ Noom | Cursor does not jump; ำ takes 1 cell |
| T3 | Backspace across `ที่` | ✅ Noom | Deleted cleanly |
| T4 | Long Thai paragraph from Claude | ✅ Noom | ~300-word reply wraps at the right edge, nothing overlaps ([screenshot](screenshots/phase0-t4-claude-paragraph.png)) |
| T5 | `echo สวัสดีครับ ภาษาไทย` in pwsh | ✅ automated (WebGL + DOM) | Every mark sits on its base consonant; needs a side-by-side look vs Windows Terminal |
| T6 | Resize with Thai on screen | ✅ Noom | Reflows correctly |
| T7 | Side-by-side with VS Code terminal | ➖ skipped | Owner decided T7 is not needed (2026-12-03); T1–T6 pass |

Screenshots: [WebGL](screenshots/phase0-t5-webgl.png), [DOM](screenshots/phase0-t5-dom.png).

Automated checks were done with the dev-only smoke mode (`$env:NTERM_SMOKE = "<png path>"; npm start`), which types a
Thai `echo` into the shell, saves a screenshot and quits.

### Observations to check in T7

`ำ` (U+0E33, width 1) is drawn squeezed into a single cell (looks a bit like `่า` compressed), in both WebGL and DOM
renderers. That is what `rescaleOverlappingGlyphs: true` does to a glyph wider than one cell, and VS Code uses the same
setting, so VS Code should look identical. If it does **not**, record it here before changing anything.

In the T4 screenshot, narrow Thai glyphs such as `เ` leave visible space in their cell (e.g. `ทุกเ ช้า`). Consolas has
no Thai, so Windows falls back to a proportional Thai font and each glyph is centred in a fixed-width cell. This is a
look, not a width bug (cursor/wrapping are correct); VS Code with the same font should look the same. A Thai-capable
monospace font in `fontFamily` would fix it once the settings UI exists.

## Other checks

- Claude Code image paste: **Alt+V** works ([screenshot](screenshots/phase0-image-paste.png)) after removing Electron's
  default application menu, whose hidden `&View` mnemonic swallowed Alt+V. Text paste is Ctrl+Shift+V.

## How to debug on a real machine

The status bar shows the renderer actually in use, the size, versions and which ConPTY is used. Switches (saved to
`%APPDATA%\n-terminal\config.json`, terminal restarts on change):

- `renderer`: auto / webgl / dom
- `lineHeight`
- `conpty.dll`: bundled (VS Code default) vs Windows inbox ConPTY

## n-terminal-tauri (Tauri 2 port), 2026-12-04

- Stack: Tauri 2.13, WebView2 158.0.4370.45, xterm.js 6.1.0-beta.337, own ConPTY wrapper with the bundled conpty.dll 1.25.260303002 (same as node-pty 1.2.0-beta.18), Windows build 26300, renderer: webgl.
- T5 (`echo` Thai in pwsh, automated smoke test): renders the same as the Electron build's screenshot `phase0-t5-webgl.png`; wraps at the right edge.
- T1 (typing `ทดสอบการพิมพ์ภาษาไทย ...` in Claude Code's input, by the owner): pass; every mark on its base, cursor right after the last character.
- T2–T4, T6, T7: not run in this build; run on s-terminal 0.2.5 below.

## s-terminal 0.2.5 (Tauri), 2026-12-07

Full rerun of T1–T6 on the installed build by the owner (Noom), so the Thai gate holds for the Tauri port, not only for
the Electron build.

- Stack: s-terminal 0.2.5, Tauri 2.13, WebView2 158.0.4370.61, xterm.js 6.1.0-beta.337, own ConPTY wrapper with the
  bundled conpty.dll, Windows build 26300, renderer in use: **webgl** (setting `auto`).
- Font: `'Cascadia Mono', 'Leelawadee UI', Consolas, monospace`, 14 px (the owner's size; default 16), lineHeight 1.2.

| # | Case | Result | Notes |
|---|---|---|---|
| T1 | Thai typed in Claude Code's input | ✅ Noom | Four lines of repeated Thai prompt wrap at the right edge; every mark on its base; cursor right after the last character ([screenshot](screenshots/tauri-t1-t4-claude-webgl.png)) |
| T2 | `ทำงาน ดำน้ำ` + ← → | ✅ Noom | |
| T3 | Backspace across `ที่` | ✅ Noom | |
| T4 | Long Thai paragraph from Claude | ✅ Noom | A ~300-word Thai paragraph from Claude: wraps at the right edge, nothing overlaps ([screenshot](screenshots/tauri-t4-claude-paragraph-webgl.png), cropped on the right) |
| T5 | `echo สวัสดีครับ ภาษาไทย` in pwsh | ✅ Noom | ([screenshot](screenshots/tauri-t5-pwsh-webgl.png)); pwsh's `echo` prints each word on its own line, as in Windows Terminal |
| T6 | Resize with Thai on screen (window edge and Ctrl+B) | ✅ Noom | |
| T7 | Side-by-side with VS Code terminal | ➖ skipped | Owner decision (2026-12-03) |

Known looks that are not failures (cell widths and the cursor are correct):

- A narrow glyph such as `เ` leaves space in its cell (e.g. `ต้องเ ปิด`), as noted for the Electron build.
- Wide consonants `ณ ญ ฒ ฌ` (and slightly `ฑ ฬ พ ฟ`) look smaller: in Leelawadee UI `ณ` is about 1.5× a Cascadia Mono
  cell, so `rescaleOverlappingGlyphs` (VS Code's value) squeezes it into its one cell. Every installed Thai font has
  `ณ` about 1.3–1.6× its other letters, so a font change does not help. The owner chose to leave it (2026-12-07).

### Font change (deviation from VS Code)

The owner found Thai hard to read with VS Code's default font (Consolas 14 px): Consolas cells are narrower than the Thai
glyphs from the fallback font, so `rescaleOverlappingGlyphs` squeezes them. Eight font settings were compared with the
app's xterm options; `'Cascadia Mono', 'Leelawadee UI'` at 16 px with lineHeight 1.2 was the most readable (wider cells,
room for marks above). It is the default from 2026-12-04, and it is applied to the projects imported from the Electron
config. Cell widths are unchanged (Unicode 11), so Claude Code's width calculation still matches.

On 2026-12-07 the default list became `'Cascadia Mono', Consolas, 'Leelawadee UI', monospace`. On a Windows Server
over Remote Desktop, Cascadia Mono was missing, so the cells came from the next font, the proportional Leelawadee UI:
each cell was as wide as a `W` and the text looked spaced out. With Consolas second, such machines get a monospace
font; where Cascadia Mono is installed nothing changes (Thai is still drawn by Leelawadee UI).

## SARA AM after a tone mark (2026-12-09, deviation from VS Code)

Testers at the owner's company reported `น้ำท่วม` and `น้ำอดน้ำใจ` as hard to read in Claude Code (screenshot from the
owner). xterm draws every cell on its own, so in `น้ำ` the tone mark (in the consonant's cell) and `ำ` (U+0E33, the
next cell) are never shaped together: the font cannot lift `้` above `ำ`'s NIKHAHIT, the two collide, and
`rescaleOverlappingGlyphs` squeezes the wide `ำ` into its one cell (the squeeze noted in Phase 0). Windows Terminal
shapes the run as a whole, so it looks right there; VS Code uses xterm.js the same way, so it should look like ours did.

Fix (owner approval, 2026-12-09), `src/renderer/lib/thai-display.ts`: PTY output is written to xterm with
consonant + [tone] + `ำ` replaced by consonant + NIKHAHIT (U+0E4D) + [tone] + SARA AA (U+0E32), the order fonts use when
they shape `ำ`. The NIKHAHIT joins the consonant's cell, where the font stacks the tone mark on it, and `า` gets the next
cell at full size. No xterm option and no width table changes: `ำ` is 1 cell and `ํ` (0) + `า` (1) is 1 cell, so Claude
Code's width calculation and the cursor still match.

- Copy (Ctrl+C / Ctrl+Shift+C / right-click), the find query and its selection, Copy command / Copy output, tab titles
  (OSC 0/2) and OSC 633 command lines are turned back into `ำ`; find also writes its query the same way (not in regex
  mode).
- Not covered: a `ำ` whose consonant came in an earlier output chunk (rare), and Ctrl+click file links whose path has
  `ำ` (link text is read cell by cell).

## s-terminal 0.2.8 (Tauri), 2026-12-12

Rerun after 0.2.8 changed an xterm option for the first time since Phase 0: `scrollbar: { width: 14, overviewRuler }`
turns on the overview ruler beside the scrollbar (command marks, find matches). 14 px is the width `fit()` already
reserved for the scrollbar, so the cell grid is unchanged. The other 0.2.8 features (sticky command header, Quick
Select, dev server links) are DOM overlays or decorations and do not touch rendering.

- Stack: s-terminal 0.2.8 (installed from the GitHub release), WebView2 158.0.4370.61, xterm.js 6.1.0-beta.337,
  bundled conpty.dll, Windows build 19045. Default font list; renderer not recorded.

| # | Case | Result | Notes |
|---|---|---|---|
| T1 | Thai typed in Claude Code's input | ✅ Noom | `ที่บ้านทำตัวไม่ถูก เราต้องออกไปดำน้ำ ผิวคล้ำ ดำผุดำว่าย มันเยี่ยมมาก`: every mark on its base, `ำ` readable after tone marks, cursor right after the last character ([screenshot](screenshots/tauri-0.2.8-t1-claude.png)) |
| T2 | ← → through Thai text | ✅ Noom | The cursor lands on whole cells (on `ไ` in [this screenshot](screenshots/tauri-0.2.8-t2-cursor.png)); no hidden space before `เ` / `ไ` |
| T3–T7 | | ➖ not rerun | Nothing in 0.2.8 affects them beyond the cell grid checked above |

The space visible before leading vowels (`มัน เยี่ยม`, `ไม่ เพี้ยน`, `ผมคิดว่า เป็น`) is the known look of narrow glyphs
such as `เ` and `ไ` in a Cascadia Mono cell (see 0.2.5), not a width error: the cursor does not stop in it.
