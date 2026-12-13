import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { MergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { oneDark } from '@codemirror/theme-one-dark';
import type { AppSettings } from '../../shared/types';
import { diffStats } from '../lib/diff-stats';
import type { DiffStats } from '../lib/diff-stats';
import { editorTheme } from '../lib/editor-theme';
import { languageFor } from '../lib/editor-languages';
import { basename } from '../lib/fs-watch';
import { useClaudeEdits } from '../store/claude-edits-store';
import { useWorkspace } from '../store/workspace-store';
import { FileIcon } from './FileIcon';
import { relativeTo } from './FileTree';

interface Props {
  /** The terminal whose Claude changes are reviewed. */
  terminalTabId: string;
  /** Project root (paths are shown relative to it). */
  root: string | undefined;
  settings: AppSettings;
  visible: boolean;
  onOpenFile(path: string): void;
}

type FileState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'binary' | 'tooLarge'; base: string }
  | { kind: 'text'; base: string; original: string; modified: string };

/** What the left side is, when it is not the copy kept before Claude's first edit. */
function baseNote(base: string): string | undefined {
  if (base === 'git') {
    return 'vs. last commit';
  }
  return base === 'none' ? 'new file' : undefined;
}

function label(root: string | undefined, path: string): string {
  return root ? relativeTo(root, path) : path;
}

interface FileProps {
  session: string;
  path: string;
  root: string | undefined;
  /** Time of Claude's last change to the file: a new value reloads the diff. */
  at: number;
  count: number;
  editing: boolean;
  collapsed: boolean;
  onToggle(): void;
  onStats(path: string, stats: DiffStats | undefined): void;
  onOpenFile(path: string): void;
}

/** One file of the review: a header and a side-by-side diff (before Claude → now). */
function ReviewFile({ session, path, root, at, count, editing, collapsed, onToggle, onStats, onOpenFile }: FileProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<FileState>({ kind: 'loading' });

  useEffect(() => {
    let alive = true;
    window.nterm.claude
      .diff(session, path)
      .then((d) => {
        if (!alive) {
          return;
        }
        setState((prev) => {
          if (d.kind !== 'text') {
            return { kind: d.kind, base: d.base };
          }
          // Unchanged: keep the editors (and where they are scrolled to).
          if (prev.kind === 'text' && prev.original === d.original && prev.modified === d.modified && prev.base === d.base) {
            return prev;
          }
          return { kind: 'text', base: d.base, original: d.original, modified: d.modified };
        });
      })
      .catch((e: unknown) => alive && setState({ kind: 'error', message: String(e) }));
    return () => {
      alive = false;
    };
  }, [session, path, at]);

  const stats = useMemo(() => (state.kind === 'text' ? diffStats(state.original, state.modified) : undefined), [state]);
  useEffect(() => {
    onStats(path, stats);
  }, [onStats, path, stats]);
  useEffect(() => () => onStats(path, undefined), [onStats, path]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || collapsed || state.kind !== 'text') {
      return;
    }
    const extensions = [
      lineNumbers(),
      editorTheme,
      oneDark,
      languageFor(basename(path)),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
    ];
    const view = new MergeView({
      parent: host,
      a: { doc: state.original, extensions },
      b: { doc: state.modified, extensions },
      gutter: true,
      highlightChanges: true,
      collapseUnchanged: { margin: 3, minSize: 8 },
    });
    return () => view.destroy();
  }, [state, collapsed, path]);

  const rel = label(root, path);
  const cut = Math.max(rel.lastIndexOf('\\'), rel.lastIndexOf('/'));
  const note = state.kind === 'text' || state.kind === 'binary' || state.kind === 'tooLarge' ? baseNote(state.base) : undefined;

  return (
    <section className="claude-review-file">
      <div className="claude-review-file-header" onClick={onToggle} title={`${path}\n${count} change(s) by Claude — click to ${collapsed ? 'show' : 'hide'} the diff`}>
        <span className="claude-edits-chevron">{collapsed ? '▸' : '▾'}</span>
        <FileIcon name={basename(path)} />
        <span className="claude-review-name">{basename(path)}</span>
        <span className="claude-review-dir">{cut > 0 ? rel.slice(0, cut) : ''}</span>
        {note && <span className="claude-review-note">{note}</span>}
        {editing && <span className="claude-pulse" title="Claude is changing this file" />}
        {stats && (
          <span className="claude-review-stats">
            <span className="add">+{stats.added}</span> <span className="del">−{stats.removed}</span>
          </span>
        )}
        <button
          className="claude-review-open"
          title="Open the file in a tab"
          onClick={(e) => {
            e.stopPropagation();
            onOpenFile(path);
          }}
        >
          Open file
        </button>
      </div>
      {!collapsed && state.kind !== 'text' && (
        <div className="claude-review-message">
          {state.kind === 'loading' && 'Loading…'}
          {state.kind === 'binary' && 'Binary file: no text diff.'}
          {state.kind === 'tooLarge' && 'File is too large to diff here.'}
          {state.kind === 'error' && `Could not load the diff: ${state.message}`}
        </div>
      )}
      {!collapsed && state.kind === 'text' && state.original === state.modified && (
        <div className="claude-review-message">No changes left: the file is as it was before Claude's first edit.</div>
      )}
      <div ref={hostRef} className="claude-review-editor" style={{ display: !collapsed && state.kind === 'text' ? 'block' : 'none' }} />
    </section>
  );
}

/**
 * Every file Claude changed in a terminal this turn, in one tab (owner decision 2026-12-13): a
 * side-by-side diff per file (before Claude's first edit → now, as in the single-file tab), with
 * +/− line counts, one after another. Follows the sidebar's list live: a new edit reloads that
 * file, a new prompt starts the list over.
 */
export function ClaudeReview({ terminalTabId, root, settings, visible, onOpenFile }: Props) {
  const edits = useClaudeEdits((s) => s.byTab[terminalTabId]);
  const session = useClaudeEdits((s) => s.tabSession[terminalTabId]);
  const terminal = useWorkspace((s) => s.tabs.find((t) => t.id === terminalTabId));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [stats, setStats] = useState<Record<string, DiffStats>>({});

  const files = edits?.files ?? [];
  const editing = new Set((edits?.editing ?? []).map((p) => p.toLowerCase()));

  const onStats = useMemo(
    () =>
      (path: string, s: DiffStats | undefined): void =>
        setStats((prev) => {
          const cur = prev[path];
          if (s ? cur?.added === s.added && cur.removed === s.removed : !cur) {
            return prev;
          }
          const next = { ...prev };
          if (s) {
            next[path] = s;
          } else {
            delete next[path];
          }
          return next;
        }),
    [],
  );

  const shown = files.filter((f) => stats[f.path]);
  const added = shown.reduce((n, f) => n + stats[f.path].added, 0);
  const removed = shown.reduce((n, f) => n + stats[f.path].removed, 0);
  const toggle = (path: string): void =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(path)) {
        next.add(path);
      }
      return next;
    });

  const style = {
    display: visible ? 'flex' : 'none',
    '--editor-font': settings.fontFamily,
    '--editor-font-size': `${settings.fontSize}px`,
  } as CSSProperties;

  return (
    <div className="file-view claude-review" style={style}>
      <div className="claude-review-header">
        <span className="claude-review-title">
          {terminal ? (
            <>
              Claude changed {files.length} file{files.length === 1 ? '' : 's'} in “{terminal.title}”
            </>
          ) : (
            'The terminal was closed'
          )}
        </span>
        {shown.length > 0 && (
          <span className="claude-review-stats">
            <span className="add">+{added}</span> <span className="del">−{removed}</span>
          </span>
        )}
        <span className="claude-review-hint">Since the last prompt · left: before Claude, right: now</span>
        {files.length > 1 && (
          <>
            <button className="claude-review-open" onClick={() => setCollapsed(new Set())}>
              Expand all
            </button>
            <button className="claude-review-open" onClick={() => setCollapsed(new Set(files.map((f) => f.path)))}>
              Collapse all
            </button>
          </>
        )}
      </div>
      <div className="claude-review-list">
        {session &&
          files.map((f) => (
            <ReviewFile
              key={f.path}
              session={session}
              path={f.path}
              root={root}
              at={f.at}
              count={f.count}
              editing={editing.has(f.path.toLowerCase())}
              collapsed={collapsed.has(f.path)}
              onToggle={() => toggle(f.path)}
              onStats={onStats}
              onOpenFile={onOpenFile}
            />
          ))}
        {(!session || files.length === 0) && (
          <div className="file-message">
            {terminal
              ? 'Claude has not changed any files in this terminal since the last prompt. This tab follows along as it does.'
              : 'Its terminal was closed, so there is nothing to review.'}
          </div>
        )}
      </div>
    </div>
  );
}
