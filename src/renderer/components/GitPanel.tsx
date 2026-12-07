import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitFileChange, GitResult, GitStatus } from '../../shared/types';
import { describeSync, useGitSync, useProjectSync } from '../store/git-sync-store';
import { ContextMenu } from './ContextMenu';
import { FileIcon } from './FileIcon';
import type { MenuItem } from './ContextMenu';

interface Props {
  /** Project folder; main resolves the repository that contains it. */
  projectDir: string;
  onOpenDiff(repoRoot: string, relPath: string, staged: boolean): void;
  onOpenFile(absPath: string): void;
}

const POLL_MS = 4000;

type Busy = 'fetch' | 'pull' | 'push' | 'commit' | 'stage' | undefined;

/** VS Code-style status letter for a change. */
function letter(f: GitFileChange, staged: boolean): string {
  if (f.conflicted) {
    return '!';
  }
  if (f.untracked) {
    return 'U';
  }
  const c = staged ? f.index : f.worktree;
  return c === '?' ? 'U' : c;
}

const LETTER_CLASS: Record<string, string> = {
  M: 'git-m',
  A: 'git-a',
  U: 'git-a',
  D: 'git-d',
  R: 'git-r',
  C: 'git-r',
  T: 'git-m',
  '!': 'git-conflict',
};

const LETTER_TITLE: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  U: 'Untracked',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  '!': 'Conflict',
};

function toAbs(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, '')}\\${rel.replace(/\//g, '\\')}`;
}

function splitName(rel: string): { name: string; dir: string } {
  const i = rel.lastIndexOf('/');
  return i < 0 ? { name: rel, dir: '' } : { name: rel.slice(i + 1), dir: rel.slice(0, i) };
}

function BranchIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.4">
        <circle cx="4.5" cy="3.5" r="1.6" />
        <circle cx="4.5" cy="12.5" r="1.6" />
        <circle cx="11.5" cy="5" r="1.6" />
        <path d="M4.5 5.1v5.8M11.5 6.6c0 3-7 2-7 4.3" />
      </g>
    </svg>
  );
}

export function GitPanel({ projectDir, onOpenDiff, onOpenFile }: Props) {
  const [status, setStatus] = useState<GitStatus | null | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [busy, setBusy] = useState<Busy>();
  const [message, setMessage] = useState('');
  const [stagedOpen, setStagedOpen] = useState(true);
  const [changesOpen, setChangesOpen] = useState(true);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | undefined>();
  const aliveRef = useRef(true);
  const sync = useProjectSync(projectDir);

  const refresh = useCallback(async () => {
    try {
      const s = await window.nterm.git.status(projectDir);
      if (aliveRef.current) {
        setStatus(s);
      }
    } catch (e) {
      if (aliveRef.current) {
        setError(String(e));
      }
    }
  }, [projectDir]);

  useEffect(() => {
    aliveRef.current = true;
    void Promise.resolve().then(refresh);
    const timer = setInterval(() => {
      if (document.hasFocus()) {
        void refresh();
      }
    }, POLL_MS);
    const onFocus = (): void => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      aliveRef.current = false;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh]);

  /** Run a git action, show its output on failure (or a short notice on success), then refresh. */
  const act = async (kind: Busy, fn: () => Promise<GitResult>, okNotice?: string): Promise<boolean> => {
    setBusy(kind);
    setError(undefined);
    setNotice(undefined);
    try {
      const r = await fn();
      if (!r.ok) {
        setError(r.output);
      } else if (okNotice) {
        setNotice(okNotice);
      }
      return r.ok;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(undefined);
      // The sidebar badge too, so it doesn't lag behind a push/pull/commit.
      void useGitSync.getState().refresh(projectDir);
      await refresh();
    }
  };

  if (status === undefined) {
    return <div className="git-panel git-note">Loading git status…</div>;
  }
  if (status === null) {
    return <div className="git-panel git-note">Not a git repository</div>;
  }

  const staged = status.files.filter((f) => !f.untracked && f.index !== '.');
  const changes = status.files.filter((f) => f.untracked || (f.worktree !== '.' && f.worktree !== ' '));
  const root = status.root;
  const hasRemote = sync?.hasRemote ?? true;
  const unpublished = status.branch !== null && !status.upstream && hasRemote;
  const syncText = describeSync({
    branch: status.branch,
    upstream: status.upstream,
    ahead: status.ahead,
    behind: status.behind,
    hasRemote,
  });

  const commit = async (): Promise<void> => {
    if (!message.trim()) {
      setError('Type a commit message first.');
      return;
    }
    if (staged.length === 0) {
      if (changes.length === 0) {
        setError('There is nothing to commit.');
        return;
      }
      // Same choice VS Code offers when nothing is staged.
      if (
        !(await window.nterm.dialog.confirm('There are no staged changes.\n\nStage all changes and commit them?', {
          title: 'Commit',
          okLabel: 'Stage all and commit',
        }))
      ) {
        return;
      }
      const okStage = await act('stage', () => window.nterm.git.stageAll(projectDir));
      if (!okStage) {
        return;
      }
    }
    const ok = await act('commit', () => window.nterm.git.commit(projectDir, message), 'Committed.');
    if (ok) {
      setMessage('');
    }
  };

  const fileMenu = (f: GitFileChange, isStaged: boolean, x: number, y: number): void => {
    const deleted = (isStaged ? f.index : f.worktree) === 'D';
    const items: MenuItem[] = [
      { label: 'Open changes', onSelect: () => onOpenDiff(root, f.path, isStaged) },
      ...(deleted ? [] : [{ label: 'Open file', onSelect: () => onOpenFile(toAbs(root, f.path)) }]),
      isStaged
        ? { label: 'Unstage', onSelect: () => void act('stage', () => window.nterm.git.unstage(projectDir, [f.path])) }
        : { label: 'Stage', onSelect: () => void act('stage', () => window.nterm.git.stage(projectDir, [f.path])) },
      ...(deleted
        ? []
        : [{ label: 'Reveal in File Explorer', onSelect: () => void window.nterm.shell.reveal(toAbs(root, f.path)).catch(() => undefined) }]),
      { label: 'Copy relative path', onSelect: () => void window.nterm.clipboard.writeText(f.path.replace(/\//g, '\\')) },
    ];
    setMenu({ x, y, items });
  };

  const renderFile = (f: GitFileChange, isStaged: boolean) => {
    const l = letter(f, isStaged);
    const { name, dir } = splitName(f.path);
    return (
      <div
        key={`${isStaged ? 's' : 'c'}:${f.path}`}
        className="git-file"
        title={`${f.path}${f.origPath ? ` (from ${f.origPath})` : ''} — ${LETTER_TITLE[l] ?? l}`}
        onClick={() => onOpenDiff(root, f.path, isStaged)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          fileMenu(f, isStaged, e.clientX, e.clientY);
        }}
      >
        <FileIcon name={name} />
        <span className={`git-file-name${l === 'D' ? ' deleted' : ''}`}>{name}</span>
        <span className="git-file-dir">{dir}</span>
        <span className="git-file-actions">
          {l !== 'D' && (
            <button
              className="icon-btn"
              title="Open file"
              onClick={(e) => {
                e.stopPropagation();
                onOpenFile(toAbs(root, f.path));
              }}
            >
              ↗
            </button>
          )}
          <button
            className="icon-btn"
            title={isStaged ? 'Unstage' : 'Stage'}
            disabled={busy !== undefined}
            onClick={(e) => {
              e.stopPropagation();
              void act('stage', () =>
                isStaged ? window.nterm.git.unstage(projectDir, [f.path]) : window.nterm.git.stage(projectDir, [f.path]),
              );
            }}
          >
            {isStaged ? '−' : '+'}
          </button>
        </span>
        <span className={`git-letter ${LETTER_CLASS[l] ?? ''}`}>{l}</span>
      </div>
    );
  };

  return (
    <div className="git-panel">
      <div className="git-bar">
        <span className="git-branch" title={status.upstream ? `Tracking ${status.upstream}` : 'No upstream branch'}>
          <BranchIcon />
          {status.branch ?? '(detached)'}
        </span>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" disabled={busy !== undefined} onClick={() => void refresh()}>
          ⟳
        </button>
        <button
          className="git-btn"
          title="Fetch"
          disabled={busy !== undefined}
          onClick={() => void act('fetch', () => window.nterm.git.fetch(projectDir), 'Fetched.')}
        >
          {busy === 'fetch' ? '…' : 'Fetch'}
        </button>
        <button
          className={`git-btn${status.behind > 0 ? ' primary' : ''}`}
          title={status.behind > 0 ? `Pull ${status.behind} commit(s) from ${status.upstream ?? 'the remote'}` : 'Pull'}
          disabled={busy !== undefined}
          onClick={() => void act('pull', () => window.nterm.git.pull(projectDir), 'Pulled.')}
        >
          {busy === 'pull' ? '…' : status.behind > 0 ? `Pull ↓${status.behind}` : 'Pull'}
        </button>
        <button
          className={`git-btn${status.ahead > 0 || unpublished ? ' primary' : ''}`}
          title={
            !status.upstream
              ? 'Publish branch'
              : status.ahead > 0
                ? `Push ${status.ahead} commit(s) to ${status.upstream}`
                : 'Push'
          }
          disabled={busy !== undefined}
          onClick={() => void act('push', () => window.nterm.git.push(projectDir), 'Pushed.')}
        >
          {busy === 'push' ? '…' : !status.upstream ? 'Publish' : status.ahead > 0 ? `Push ↑${status.ahead}` : 'Push'}
        </button>
      </div>
      {syncText && <div className="git-syncline">{syncText}</div>}

      <textarea
        className="git-message"
        placeholder="Message (Ctrl+Enter to commit)"
        rows={2}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && e.ctrlKey) {
            e.preventDefault();
            void commit();
          }
        }}
      />
      <button className="git-commit" disabled={busy !== undefined} onClick={() => void commit()}>
        {busy === 'commit' ? 'Committing…' : '✓ Commit'}
      </button>

      {error && (
        <div className="git-error">
          <pre>{error}</pre>
          <button className="icon-btn" title="Dismiss" onClick={() => setError(undefined)}>
            ×
          </button>
        </div>
      )}
      {notice && !error && <div className="git-notice">{notice}</div>}

      {staged.length > 0 && (
        <>
          <div className="git-section" onClick={() => setStagedOpen((v) => !v)}>
            <span>{stagedOpen ? '▾' : '▸'} Staged changes</span>
            <span className="git-count">{staged.length}</span>
            <button
              className="icon-btn"
              title="Unstage all"
              disabled={busy !== undefined}
              onClick={(e) => {
                e.stopPropagation();
                void act('stage', () => window.nterm.git.unstage(projectDir, 'all'));
              }}
            >
              −
            </button>
          </div>
          {stagedOpen && staged.map((f) => renderFile(f, true))}
        </>
      )}
      <div className="git-section" onClick={() => setChangesOpen((v) => !v)}>
        <span>{changesOpen ? '▾' : '▸'} Changes</span>
        <span className="git-count">{changes.length}</span>
        {changes.length > 0 && (
          <button
            className="icon-btn"
            title="Stage all"
            disabled={busy !== undefined}
            onClick={(e) => {
              e.stopPropagation();
              void act('stage', () => window.nterm.git.stageAll(projectDir));
            }}
          >
            +
          </button>
        )}
      </div>
      {changesOpen && changes.map((f) => renderFile(f, false))}
      {changes.length === 0 && staged.length === 0 && <div className="git-note">No changes</div>}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(undefined)} />}
    </div>
  );
}
