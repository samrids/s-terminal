import { useEffect, useRef, useState } from 'react';
import { KEYS } from '../lib/shortcuts';

interface Props {
  onSettings(): void;
  /** Snippets for all projects (Quick Open, `>`). */
  onSnippets(): void;
  onShortcuts(): void;
  onAbout(): void;
  /** The menu was dismissed without picking anything (Escape): give focus back to the terminal. */
  onClosed(): void;
}

function HamburgerIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

/** The ☰ button at the top right and its dropdown. */
export function AppMenu({ onSettings, onSnippets, onShortcuts, onAbout, onClosed }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        onClosed();
      }
    };
    const onBlur = (): void => setOpen(false);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, onClosed]);

  const pick = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  return (
    <div ref={ref} className="app-menu">
      <button
        className={`app-menu-button${open ? ' open' : ''}`}
        title="Menu"
        aria-label="Menu"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <HamburgerIcon />
      </button>
      {open && (
        <div className="app-menu-dropdown context-menu" role="menu">
          <button role="menuitem" className="context-menu-item" onClick={pick(onSettings)}>
            <span>Settings…</span>
            <span className="context-menu-hint">{KEYS.settings}</span>
          </button>
          <button
            role="menuitem"
            className="context-menu-item"
            title="Text to paste into a terminal: Ctrl+P, then >"
            onClick={pick(onSnippets)}
          >
            <span>Snippets…</span>
          </button>
          <button role="menuitem" className="context-menu-item" onClick={pick(onShortcuts)}>
            <span>Keyboard shortcuts</span>
            <span className="context-menu-hint">{KEYS.shortcuts}</span>
          </button>
          <div className="context-menu-separator" />
          <button
            role="menuitem"
            className="context-menu-item"
            title="The app's log file: errors and what happened at startup"
            onClick={pick(() => void window.nterm.app.openLogs().catch(() => undefined))}
          >
            <span>Open logs folder</span>
          </button>
          <button role="menuitem" className="context-menu-item" onClick={pick(onAbout)}>
            <span>About s-terminal</span>
          </button>
        </div>
      )}
    </div>
  );
}
