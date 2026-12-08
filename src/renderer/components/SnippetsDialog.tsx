import { useCallback, useEffect, useRef, useState } from 'react';
import { SNIPPET_LIMITS } from '../../shared/types';
import type { Snippet } from '../../shared/types';
import { cleanSnippets, newSnippet } from '../lib/snippets';

interface Props {
  /** "Snippets" or "Snippets: <project>". */
  title: string;
  /** Who sees these snippets, shown under the title. */
  scope: string;
  snippets: readonly Snippet[];
  onSave(snippets: Snippet[]): void;
  onClose(): void;
}

/**
 * Edit a list of snippets (global: ☰ → Snippets…; a project's: its right-click menu). Edits stay
 * in the dialog until Save; empty entries are dropped then.
 */
export function SnippetsDialog({ title, scope, snippets, onSave, onClose }: Props) {
  const [draft, setDraft] = useState<Snippet[]>(() => (snippets.length > 0 ? snippets.map((s) => ({ ...s })) : [newSnippet()]));
  /** A snippet just added: its name field gets focus once it is rendered. */
  const focusRef = useRef<string | undefined>(undefined);
  const listRef = useRef<HTMLDivElement>(null);
  const changed = JSON.stringify(cleanSnippets(draft)) !== JSON.stringify(cleanSnippets(snippets));

  const cancel = useCallback(() => {
    if (!changed) {
      onClose();
      return;
    }
    void window.nterm.dialog
      .confirm('Discard your changes to the snippets?', { title: 'Unsaved snippets', okLabel: 'Discard', warning: true })
      .then((ok) => ok && onClose());
  }, [changed, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cancel]);

  useEffect(() => {
    const id = focusRef.current;
    if (id) {
      focusRef.current = undefined;
      listRef.current?.querySelector<HTMLInputElement>(`[data-snippet="${id}"] input[type="text"]`)?.focus();
    }
  }, [draft]);

  const update = (id: string, patch: Partial<Snippet>): void =>
    setDraft((d) => d.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const move = (index: number, delta: -1 | 1): void =>
    setDraft((d) => {
      const next = [...d];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item);
      return next;
    });
  const add = (): void => {
    const s = newSnippet();
    focusRef.current = s.id;
    setDraft((d) => [...d, s]);
  };

  return (
    <div className="modal-backdrop" onMouseDown={cancel}>
      <div
        className="settings-dialog snippets-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="snippets-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 id="snippets-title" className="settings-title">
          {title}
        </h2>
        <div className="snippets-scope">
          {scope} Use them with <kbd>Ctrl+P</kbd> then <kbd>&gt;</kbd>: the text is pasted into the terminal you are in, not
          run, unless <em>Run</em> is ticked (then Enter follows).
        </div>
        <div className="snippets-list" ref={listRef}>
          {draft.map((s, i) => (
            <div key={s.id} className="snippet-card" data-snippet={s.id}>
              <div className="snippet-head">
                <input
                  type="text"
                  value={s.name}
                  maxLength={SNIPPET_LIMITS.name}
                  placeholder="Name (default: the first line)"
                  autoFocus={snippets.length === 0 && i === 0}
                  spellCheck={false}
                  onChange={(e) => update(s.id, { name: e.target.value })}
                />
                <label className="snippet-run" title="Press Enter after pasting">
                  <input type="checkbox" checked={s.run === true} onChange={(e) => update(s.id, { run: e.target.checked })} />
                  Run
                </label>
                <button className="icon-btn" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button className="icon-btn" title="Move down" disabled={i === draft.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button
                  className="icon-btn"
                  title="Delete this snippet"
                  onClick={() => setDraft((d) => d.filter((x) => x.id !== s.id))}
                >
                  ×
                </button>
              </div>
              <textarea
                value={s.text}
                maxLength={SNIPPET_LIMITS.text}
                rows={Math.min(8, Math.max(2, s.text.split('\n').length))}
                placeholder="Text to paste, e.g. npm run dev, or a prompt for Claude"
                spellCheck={false}
                onChange={(e) => update(s.id, { text: e.target.value })}
              />
            </div>
          ))}
          {draft.length === 0 && <div className="snippets-empty">No snippets.</div>}
        </div>
        <div className="settings-actions">
          <button className="settings-reset" disabled={draft.length >= SNIPPET_LIMITS.count} onClick={add}>
            + Add snippet
          </button>
          <span className="spacer" />
          <button className="settings-reset" onClick={cancel}>
            Cancel
          </button>
          <button
            className="about-close"
            onClick={() => {
              onSave(cleanSnippets(draft));
              onClose();
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
