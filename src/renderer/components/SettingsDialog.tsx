import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, FONT_SIZE_MAX, FONT_SIZE_MIN, GLOBAL_HOTKEYS } from '../../shared/types';
import type { AppSettings, RendererKind, ShellKind, TerminalThemeId } from '../../shared/types';
import { TERMINAL_SCHEMES, terminalScheme } from '../lib/terminal-themes';

interface Props {
  settings: AppSettings;
  /** The show/hide shortcut could not be registered. */
  hotkeyError?: string;
  onChange(patch: Partial<AppSettings>): void;
  onClose(): void;
}

const LINE_HEIGHT_MIN = 0.8;
const LINE_HEIGHT_MAX = 2;

const SHELLS: { value: ShellKind; label: string }[] = [
  { value: 'pwsh', label: 'PowerShell 7 (pwsh)' },
  { value: 'powershell', label: 'Windows PowerShell 5.1' },
  { value: 'cmd', label: 'Command Prompt (cmd)' },
  { value: 'wsl', label: 'WSL' },
];

/** The 16 ANSI colors, normal then bright, for the scheme preview. */
const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

const RENDERERS: { value: RendererKind; label: string }[] = [
  { value: 'auto', label: 'auto (WebGL, DOM if it fails)' },
  { value: 'webgl', label: 'webgl' },
  { value: 'dom', label: 'dom' },
];

/** A number field that keeps what the user types and applies it only when it is valid. */
function NumberField(props: {
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit(v: number): void;
}) {
  const { value, min, max, step, onCommit } = props;
  const [draft, setDraft] = useState(String(value));
  // Follow outside changes (e.g. Reset to defaults) without clobbering what is being typed.
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (Number(draft) !== value) {
      setDraft(String(value));
    }
  }
  return (
    <input
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= max) {
          onCommit(v);
        }
      }}
      onBlur={() => setDraft(String(value))}
    />
  );
}

/** ☰ → Settings (Ctrl+,). Changes apply right away, like VS Code. */
export function SettingsDialog({ settings, hotkeyError, onChange, onClose }: Props) {
  const scheme = terminalScheme(settings.terminalTheme).theme;
  // The font is applied on Enter / leaving the field, not on every keystroke (each one relayouts every terminal).
  const [font, setFont] = useState(settings.fontFamily);
  const [seenFont, setSeenFont] = useState(settings.fontFamily);
  if (settings.fontFamily !== seenFont) {
    setSeenFont(settings.fontFamily);
    setFont(settings.fontFamily);
  }
  const commitFont = (): void => {
    const v = font.trim();
    if (v === '') {
      setFont(settings.fontFamily);
    } else if (v !== settings.fontFamily) {
      onChange({ fontFamily: v });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const isDefault = (Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[])
    .filter((k) => k !== 'sidebarWidth')
    .every((k) => settings[k] === DEFAULT_SETTINGS[k]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="settings-title" className="settings-title">
          Settings
        </h2>

        <section className="settings-section">
          <h3>Terminal font</h3>
          <label className="settings-row">
            <span className="settings-label">Font family</span>
            <input
              type="text"
              className="settings-font"
              spellCheck={false}
              value={font}
              onChange={(e) => setFont(e.target.value)}
              onBlur={commitFont}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  commitFont();
                }
              }}
            />
          </label>
          <div className="settings-hint">
            CSS font list. Default: <code>{DEFAULT_SETTINGS.fontFamily}</code> (Leelawadee UI draws the Thai glyphs). Also
            used by the file editor.
          </div>
          <label className="settings-row">
            <span className="settings-label">Font size (px)</span>
            <NumberField
              value={settings.fontSize}
              min={FONT_SIZE_MIN}
              max={FONT_SIZE_MAX}
              step={1}
              onCommit={(v) => onChange({ fontSize: Math.round(v) })}
            />
          </label>
          <label className="settings-row">
            <span className="settings-label">Line height</span>
            <NumberField
              value={settings.lineHeight}
              min={LINE_HEIGHT_MIN}
              max={LINE_HEIGHT_MAX}
              step={0.05}
              onCommit={(v) => onChange({ lineHeight: Math.round(v * 100) / 100 })}
            />
          </label>
          <div
            className="settings-preview"
            style={{
              fontFamily: settings.fontFamily,
              fontSize: settings.fontSize,
              lineHeight: settings.lineHeight,
              background: scheme.background,
              color: scheme.foreground,
            }}
          >
            ที่บ้านทำตัวไม่ถูก ทำงาน ดำน้ำ — The quick brown fox 0123456789
          </div>
        </section>

        <section className="settings-section">
          <h3>Terminal colors</h3>
          <label className="settings-row">
            <span className="settings-label">Color scheme</span>
            <select
              value={settings.terminalTheme}
              onChange={(e) => onChange({ terminalTheme: e.target.value as TerminalThemeId })}
            >
              {TERMINAL_SCHEMES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <div className="settings-scheme" style={{ background: scheme.background, color: scheme.foreground }}>
            <div className="settings-scheme-line">
              <span style={{ color: scheme.green }}>PS</span> C:\project&gt; git status{' '}
              <span style={{ color: scheme.brightBlack }}># ที่บ้านทำตัวไม่ถูก</span>
            </div>
            <div className="settings-scheme-line">
              <span style={{ color: scheme.red }}>modified: src/app.ts</span>{' '}
              <span style={{ color: scheme.yellow }}>warning</span> <span style={{ color: scheme.blue }}>info</span>{' '}
              <span style={{ color: scheme.cyan }}>https://example.com</span>{' '}
              <span style={{ background: scheme.selectionBackground }}>selected</span>
            </div>
            <div className="settings-scheme-chips" aria-hidden="true">
              {ANSI_KEYS.map((k) => (
                <span key={k} title={k} style={{ background: scheme[k] }} />
              ))}
            </div>
          </div>
          <div className="settings-hint">Colors only: Claude Code keeps its own colors, shells and tools use these.</div>
        </section>

        <section className="settings-section">
          <h3>Shell</h3>
          <label className="settings-row">
            <span className="settings-label">Default shell</span>
            <select
              value={settings.defaultShell}
              onChange={(e) => onChange({ defaultShell: e.target.value as ShellKind })}
            >
              {SHELLS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <div className="settings-hint">For new terminals. Open terminals keep their shell.</div>
        </section>

        <section className="settings-section">
          <h3>Window</h3>
          <label className="settings-row">
            <span className="settings-label">Show / hide</span>
            <select value={settings.globalHotkey} onChange={(e) => onChange({ globalHotkey: e.target.value })}>
              {GLOBAL_HOTKEYS.map((h) => (
                <option key={h} value={h}>
                  {h === '' ? 'Off' : h}
                </option>
              ))}
            </select>
          </label>
          {hotkeyError ? (
            <div className="settings-hint settings-error">{hotkeyError}</div>
          ) : (
            <div className="settings-hint">
              Works from any app: brings s-terminal to the front, or minimizes it when it is already in front.
            </div>
          )}
        </section>

        <section className="settings-section">
          <h3>Terminal output</h3>
          <label className="settings-row settings-check">
            <input
              type="checkbox"
              checked={settings.restoreOutput}
              onChange={(e) => onChange({ restoreOutput: e.target.checked })}
            />
            <span>Show each terminal's last output again after a restart</span>
          </label>
          <div className="settings-hint">
            Project terminals keep their last 1000 lines in %APPDATA%\s-terminal\scrollback (plain text, so anything
            shown on screen, e.g. a token, is stored there too). Turning this off deletes it.
          </div>
          <label className="settings-row settings-check">
            <input
              type="checkbox"
              checked={settings.notifyCommands}
              onChange={(e) => onChange({ notifyCommands: e.target.checked })}
            />
            <span>Notify me when a long command finishes</span>
          </label>
          <div className="settings-hint">
            A Windows notification when a command that ran 15 seconds or more (a build, the tests…) finishes in a
            terminal you aren't looking at, with ✓ or ✗ and how long it took. PowerShell and shells with their own
            integration (e.g. WSL); not cmd, and not <code>claude</code> itself (see below).
          </div>
        </section>

        <section className="settings-section">
          <h3>Claude Code</h3>
          <label className="settings-row settings-check">
            <input
              type="checkbox"
              checked={settings.notifications}
              onChange={(e) => onChange({ notifications: e.target.checked })}
            />
            <span>Notify me when Claude needs me or finishes</span>
          </label>
          <div className="settings-hint">
            A Windows notification, only for terminals you aren't looking at; click it to open that terminal. Tabs
            always show Claude's status: spinner = working, amber = waiting for you, ✓ = finished.
          </div>
          <label className="settings-row settings-check">
            <input
              type="checkbox"
              checked={settings.resumeClaude}
              onChange={(e) => onChange({ resumeClaude: e.target.checked })}
            />
            <span>Resume Claude sessions after a restart</span>
          </label>
          <div className="settings-hint">
            A project terminal that was still running Claude when s-terminal closed runs{' '}
            <code>claude --resume &lt;session&gt;</code> when it opens again, so the conversation carries on.
          </div>
        </section>

        <section className="settings-section">
          <h3>Advanced (for debugging Thai rendering)</h3>
          <label className="settings-row">
            <span className="settings-label">Renderer</span>
            <select value={settings.renderer} onChange={(e) => onChange({ renderer: e.target.value as RendererKind })}>
              {RENDERERS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="settings-row settings-check">
            <input
              type="checkbox"
              checked={settings.useConptyDll}
              onChange={(e) => onChange({ useConptyDll: e.target.checked })}
            />
            <span>Use the bundled conpty.dll (VS Code default) instead of Windows' own ConPTY</span>
          </label>
          <div className="settings-hint">The ConPTY choice applies to new terminals.</div>
        </section>

        <div className="settings-actions">
          <button
            className="settings-reset"
            disabled={isDefault}
            onClick={() => onChange({ ...DEFAULT_SETTINGS, sidebarWidth: settings.sidebarWidth })}
          >
            Reset to defaults
          </button>
          <span className="spacer" />
          <button className="about-close" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
