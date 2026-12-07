import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { basicSetup } from 'codemirror';
import { EditorState, Prec, Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import type { AppSettings } from '../../shared/types';
import type { FileReveal } from '../store/workspace-store';
import { basename, dirname, watchDir } from '../lib/fs-watch';
import { languageFor } from '../lib/editor-languages';
import { editorTheme } from '../lib/editor-theme';

interface Props {
  path: string;
  settings: AppSettings;
  visible: boolean;
  focusToken?: number;
  /** Put the cursor here (e.g. a Ctrl+clicked `file:line` in a terminal). */
  reveal?: FileReveal;
  onDirty(dirty: boolean): void;
}

type Status =
  | { kind: 'loading' }
  | { kind: 'text' }
  | { kind: 'binary' | 'tooLarge'; size: number }
  | { kind: 'error'; message: string };

type Banner = { kind: 'conflict'; diskText: string } | { kind: 'deleted' } | undefined;

/** How the file looked on disk, so saving writes it back the same way. */
interface Saved {
  doc: Text;
  eol: '\n' | '\r\n';
  bom: boolean;
}

function parse(content: string): { text: string; eol: '\n' | '\r\n'; bom: boolean } {
  const bom = content.startsWith('\uFEFF');
  const body = bom ? content.slice(1) : content;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  return { text: body.replace(/\r\n/g, '\n'), eol, bom };
}

/** Replace only the part that differs, so the cursor and scroll position survive a reload. */
function minimalChange(oldText: string, newText: string): { from: number; to: number; insert: string } | undefined {
  if (oldText === newText) {
    return undefined;
  }
  let start = 0;
  const max = Math.min(oldText.length, newText.length);
  while (start < max && oldText.charCodeAt(start) === newText.charCodeAt(start)) {
    start++;
  }
  let endOld = oldText.length;
  let endNew = newText.length;
  while (endOld > start && endNew > start && oldText.charCodeAt(endOld - 1) === newText.charCodeAt(endNew - 1)) {
    endOld--;
    endNew--;
  }
  return { from: start, to: endOld, insert: newText.slice(start, endNew) };
}


/** One editor per open file. Hidden with CSS when the tab isn't active (keeps undo history). */
export function FileView({ path, settings, visible, focusToken, reveal, onDirty }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | undefined>(undefined);
  const savedRef = useRef<Saved>({ doc: Text.empty, eol: '\n', bom: false });
  const dirtyRef = useRef(false);
  /** The file changed on disk while we had unsaved edits, and the user hasn't decided yet. */
  const conflictRef = useRef(false);
  const onDirtyRef = useRef(onDirty);
  const revealedRef = useRef<number | undefined>(undefined);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [banner, setBanner] = useState<Banner>();
  const [saveError, setSaveError] = useState<string | undefined>();

  useEffect(() => {
    onDirtyRef.current = onDirty;
  }, [onDirty]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    let disposed = false;

    const setDirty = (d: boolean): void => {
      if (dirtyRef.current !== d) {
        dirtyRef.current = d;
        onDirtyRef.current(d);
      }
    };

    const markSaved = (text: string, eol: Saved['eol'], bom: boolean): void => {
      savedRef.current = { doc: Text.of(text.split('\n')), eol, bom };
    };

    const save = async (): Promise<void> => {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      if (
        conflictRef.current &&
        !(await window.nterm.dialog.confirm(
          'This file was changed on disk (e.g. by Claude) after you started editing.\n\nOverwrite it with your version? Their changes will be lost.',
          { title: 'File changed on disk', okLabel: 'Overwrite', warning: true },
        ))
      ) {
        return;
      }
      const { eol, bom } = savedRef.current;
      const text = view.state.doc.toString();
      const out = (bom ? '\uFEFF' : '') + (eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text);
      try {
        await window.nterm.fs.writeFile(path, out);
        markSaved(text, eol, bom);
        setDirty(!view.state.doc.eq(savedRef.current.doc));
        conflictRef.current = false;
        setBanner(undefined);
        setSaveError(undefined);
      } catch (e) {
        setSaveError(String(e));
      }
    };

    const extensions = [
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-s',
                preventDefault: true,
                run: () => {
                  void save();
                  return true;
                },
              },
            ]),
          ),
          basicSetup,
          editorTheme,
          oneDark,
          languageFor(basename(path)),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              setDirty(!u.state.doc.eq(savedRef.current.doc));
            }
          }),
    ];
    const view = new EditorView({ parent: host, state: EditorState.create({ doc: '', extensions }) });
    viewRef.current = view;

    /** Put text into the editor as the new "saved" content, keeping the cursor where possible. */
    const applyDisk = (text: string, eol: Saved['eol'], bom: boolean): void => {
      const change = minimalChange(view.state.doc.toString(), text);
      markSaved(text, eol, bom);
      if (change) {
        view.dispatch({ changes: change, userEvent: 'reload' });
      }
      setDirty(!view.state.doc.eq(savedRef.current.doc));
    };

    const load = async (initial: boolean): Promise<void> => {
      let res;
      try {
        res = await window.nterm.fs.readFile(path);
      } catch (e) {
        if (disposed) {
          return;
        }
        if (initial) {
          setStatus({ kind: 'error', message: String(e) });
        } else {
          setBanner({ kind: 'deleted' });
        }
        return;
      }
      if (disposed) {
        return;
      }
      if (res.kind !== 'text') {
        setStatus({ kind: res.kind, size: res.size });
        return;
      }
      const { text, eol, bom } = parse(res.content);
      if (initial) {
        // A fresh state, so loading the file is not an undoable edit.
        markSaved(text, eol, bom);
        view.setState(EditorState.create({ doc: text, extensions }));
        setDirty(false);
        setStatus({ kind: 'text' });
        return;
      }
      const saved = savedRef.current.doc.toString();
      if (text === saved) {
        setBanner((b) => (b?.kind === 'deleted' ? undefined : b));
        return; // Our own save, or a touch without content change.
      }
      if (!dirtyRef.current) {
        // Changed outside (e.g. by Claude) and we have no edits: follow it live.
        applyDisk(text, eol, bom);
        conflictRef.current = false;
        setBanner(undefined);
      } else {
        conflictRef.current = true;
        setBanner({ kind: 'conflict', diskText: text });
      }
    };

    void load(true);
    const name = basename(path).toLowerCase();
    const unwatch = watchDir(dirname(path), (changed) => {
      if (changed === null || changed.toLowerCase() === name) {
        void load(false);
      }
    });

    return () => {
      disposed = true;
      unwatch();
      view.destroy();
      viewRef.current = undefined;
    };
  }, [path]);

  useEffect(() => {
    if (visible && status.kind === 'text') {
      viewRef.current?.requestMeasure();
      viewRef.current?.focus();
    }
  }, [visible, focusToken, status.kind]);

  // Once the text is loaded, move to the requested line/column (each reveal token once).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !reveal || status.kind !== 'text' || revealedRef.current === reveal.token) {
      return;
    }
    revealedRef.current = reveal.token;
    const { doc } = view.state;
    const line = doc.line(Math.min(Math.max(1, reveal.line), doc.lines));
    const pos = line.from + Math.min(Math.max(0, (reveal.col ?? 1) - 1), line.length);
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    if (visible) {
      view.focus();
    }
  }, [reveal, status.kind, visible]);

  const reloadFromDisk = (diskText: string): void => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    const change = minimalChange(view.state.doc.toString(), diskText);
    savedRef.current = { ...savedRef.current, doc: Text.of(diskText.split('\n')) };
    if (change) {
      view.dispatch({ changes: change, userEvent: 'reload' });
    }
    dirtyRef.current = false;
    conflictRef.current = false;
    onDirtyRef.current(false);
    setBanner(undefined);
    view.focus();
  };

  const style = {
    display: visible ? 'flex' : 'none',
    '--editor-font': settings.fontFamily,
    '--editor-font-size': `${settings.fontSize}px`,
  } as CSSProperties;

  return (
    <div className="file-view" style={style}>
      {banner?.kind === 'conflict' && (
        <div className="file-banner warn">
          <span>This file was changed on disk (e.g. by Claude) while you have unsaved edits.</span>
          <button onClick={() => reloadFromDisk(banner.diskText)}>Reload from disk</button>
          <button
            onClick={() => {
              // The user decided: the next save overwrites without asking again.
              conflictRef.current = false;
              setBanner(undefined);
            }}
          >
            Keep my version
          </button>
        </div>
      )}
      {banner?.kind === 'deleted' && (
        <div className="file-banner warn">
          <span>This file was deleted or moved on disk. Ctrl+S saves it again.</span>
          <button onClick={() => setBanner(undefined)}>Dismiss</button>
        </div>
      )}
      {saveError && (
        <div className="file-banner error">
          <span>Could not save: {saveError}</span>
          <button onClick={() => setSaveError(undefined)}>Dismiss</button>
        </div>
      )}
      {status.kind !== 'text' && (
        <div className="file-message">
          {status.kind === 'loading' && 'Loading…'}
          {status.kind === 'binary' && `Binary file (${status.size.toLocaleString()} bytes) — not shown.`}
          {status.kind === 'tooLarge' && `File is too large to edit here (${(status.size / 1048576).toFixed(1)} MB).`}
          {status.kind === 'error' && `Could not open file: ${status.message}`}
        </div>
      )}
      <div ref={hostRef} className="file-editor" style={{ display: status.kind === 'text' ? 'block' : 'none' }} />
    </div>
  );
}
