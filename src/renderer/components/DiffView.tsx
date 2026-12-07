import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { MergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import type { AppSettings } from '../../shared/types';
import { editorTheme } from '../lib/editor-theme';
import { languageFor } from '../lib/editor-languages';
import { basename, dirname, watchDir } from '../lib/fs-watch';
import { imageMimeType } from '../lib/image-files';
import { ImagePreview } from './ImageView';

interface Props {
  /** Project folder (git calls are scoped to it). */
  projectDir: string;
  /** Absolute path of the file (for watching / language). */
  filePath: string;
  /** Repo-relative path. */
  relPath: string;
  /** true = HEAD -> index, false = index -> working tree. */
  staged: boolean;
  /** Set: compare the file before Claude's first edit in this terminal session with the file now. */
  claudeSession?: string;
  settings: AppSettings;
  visible: boolean;
  focusToken?: number;
}

type State = { kind: 'loading' } | { kind: 'binary' | 'tooLarge' } | { kind: 'error'; message: string } | { kind: 'text' };

/** Read-only side-by-side diff of one file (VS Code's "Open Changes"). */
export function DiffView({ projectDir, filePath, relPath, staged, claudeSession, settings, visible, focusToken }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<MergeView | undefined>(undefined);
  const lastRef = useRef<{ original: string; modified: string } | undefined>(undefined);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [identical, setIdentical] = useState(false);
  /** Claude diffs: what the left side is. */
  const [base, setBase] = useState<'snapshot' | 'git' | 'none'>('snapshot');

  const load = useCallback(async () => {
    let diff;
    try {
      if (claudeSession) {
        const d = await window.nterm.claude.diff(claudeSession, filePath);
        setBase(d.base);
        diff = d;
      } else {
        diff = await window.nterm.git.diff(projectDir, relPath, staged);
      }
    } catch (e) {
      setState({ kind: 'error', message: String(e) });
      return;
    }
    if (diff.kind !== 'text') {
      viewRef.current?.destroy();
      viewRef.current = undefined;
      setState({ kind: diff.kind });
      return;
    }
    const last = lastRef.current;
    if (last && last.original === diff.original && last.modified === diff.modified && viewRef.current) {
      return; // unchanged: keep scroll position
    }
    lastRef.current = { original: diff.original, modified: diff.modified };
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const extensions = [
      lineNumbers(),
      editorTheme,
      oneDark,
      languageFor(basename(filePath)),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
    ];
    viewRef.current?.destroy();
    viewRef.current = new MergeView({
      parent: host,
      a: { doc: diff.original, extensions },
      b: { doc: diff.modified, extensions },
      gutter: true,
      highlightChanges: true,
      // Long unchanged stretches fold away, like VS Code's "collapse unchanged regions".
      collapseUnchanged: { margin: 3, minSize: 8 },
    });
    setIdentical(diff.original === diff.modified);
    setState({ kind: 'text' });
  }, [projectDir, relPath, staged, filePath, claudeSession]);

  useEffect(() => {
    // Load asynchronously (state is only set once git answers).
    void Promise.resolve().then(load);
    // Working-tree diffs follow the file live (e.g. while Claude edits it).
    const unwatch = staged ? undefined : watchDir(dirname(filePath), (name) => {
      if (name === null || name.toLowerCase() === basename(filePath).toLowerCase()) {
        void load();
      }
    });
    return () => {
      unwatch?.();
      viewRef.current?.destroy();
      viewRef.current = undefined;
      lastRef.current = undefined;
    };
  }, [load, staged, filePath]);

  // The index may have changed while hidden (stage/unstage): refresh when shown.
  useEffect(() => {
    if (visible) {
      void Promise.resolve().then(load);
    }
  }, [visible, focusToken, load]);

  const imageMime = imageMimeType(filePath);
  const style = {
    display: visible ? 'flex' : 'none',
    '--editor-font': settings.fontFamily,
    '--editor-font-size': `${settings.fontSize}px`,
  } as CSSProperties;

  return (
    <div className="file-view diff-view" style={style}>
      <div className="diff-header">
        <span
          className="diff-side"
          title={
            claudeSession && base !== 'snapshot'
              ? 'Claude changed this file without its Edit/Write tools (e.g. through a command), so no copy was kept before the change'
              : undefined
          }
        >
          {claudeSession
            ? base === 'git'
              ? 'Last commit (HEAD)'
              : base === 'none'
                ? 'No earlier copy'
                : 'Before Claude'
            : staged
              ? 'HEAD'
              : 'Index'}
        </span>
        <span className="diff-path">{relPath}</span>
        <span className="diff-side">{claudeSession ? 'Now' : staged ? 'Index (staged)' : 'Working tree'}</span>
      </div>
      {identical && state.kind === 'text' && <div className="file-banner warn"><span>No changes in this view.</span></div>}
      {state.kind === 'binary' && imageMime ? (
        <>
          <div className="file-banner">
            <span>Image: no side-by-side diff. Showing the file as it is now.</span>
          </div>
          <ImagePreview path={filePath} mimeType={imageMime} />
        </>
      ) : state.kind !== 'text' && (
        <div className="file-message">
          {state.kind === 'loading' && 'Loading…'}
          {state.kind === 'binary' && 'Binary file — no text diff.'}
          {state.kind === 'tooLarge' && 'File is too large to diff here.'}
          {state.kind === 'error' && `Could not load the diff: ${state.message}`}
        </div>
      )}
      <div ref={hostRef} className="diff-editor" style={{ display: state.kind === 'text' ? 'block' : 'none' }} />
    </div>
  );
}
