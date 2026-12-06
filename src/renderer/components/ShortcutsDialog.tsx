import { useEffect, useMemo, useState } from 'react';
import { shortcutGroups } from '../lib/shortcuts';
import type { Shortcut } from '../lib/shortcuts';

interface Props {
  /** The show/hide shortcut chosen in Settings ('' = off). */
  hotkey: string;
  onClose(): void;
}

/** "Ctrl+Shift+J" as separate keys. */
function Combo({ combo }: { combo: string }) {
  const parts = combo.split('+');
  return (
    <span className="shortcuts-combo">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && <span className="shortcuts-plus">+</span>}
          <kbd>{p}</kbd>
        </span>
      ))}
    </span>
  );
}

function matches(item: Shortcut, q: string): boolean {
  return [item.action, item.note ?? '', ...item.keys].some((s) => s.toLowerCase().includes(q));
}

/** ☰ → Keyboard shortcuts (Ctrl+Shift+/): every shortcut, grouped, with a filter. */
export function ShortcutsDialog({ hotkey, onClose }: Props) {
  const [filter, setFilter] = useState('');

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

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return shortcutGroups(hotkey)
      .map((g) => ({ ...g, items: q && !g.title.toLowerCase().includes(q) ? g.items.filter((i) => matches(i, q)) : g.items }))
      .filter((g) => g.items.length > 0);
  }, [filter, hotkey]);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="shortcuts-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="shortcuts-header">
          <h2 id="shortcuts-title" className="settings-title">
            Keyboard shortcuts
          </h2>
          <input
            className="shortcuts-filter"
            autoFocus
            spellCheck={false}
            placeholder="Filter, e.g. claude or Ctrl+P"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Filter shortcuts"
          />
        </div>
        <div className="shortcuts-body">
          {groups.map((g) => (
            <section key={g.title} className="shortcuts-group">
              <h3>{g.title}</h3>
              <table>
                <tbody>
                  {g.items.map((item) => (
                    <tr key={item.action}>
                      <td className="shortcuts-keys">
                        {item.keys.length === 0 ? (
                          <span className="shortcuts-off">Off</span>
                        ) : (
                          // Alternatives one per line, so the key column has the same width everywhere.
                          item.keys.map((k) => (
                            <div key={k} className="shortcuts-alt">
                              <Combo combo={k} />
                            </div>
                          ))
                        )}
                      </td>
                      <td>
                        <div>{item.action}</div>
                        {item.note && <div className="shortcuts-note">{item.note}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
          {groups.length === 0 && <div className="shortcuts-empty">No shortcut matches “{filter}”.</div>}
        </div>
        <div className="shortcuts-footer">
          <button className="about-close" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
