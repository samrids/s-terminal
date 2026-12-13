import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import type { ClaudeSessionInfo, Project } from '../../shared/types';
import { UNTITLED, matchSessions, sessionAge, sessionFolder, sessionSource } from '../lib/claude-sessions';
import { useWorkspace } from '../store/workspace-store';
import { Highlight } from './QuickOpen';

interface Props {
  project: Project;
  onClose(): void;
  /** Resume the session in a new terminal of the project. */
  onResume(session: ClaudeSessionInfo): void;
  /** The session already runs in this terminal: go there instead. */
  onActivateTab(tabId: string): void;
}

/**
 * Right-click a project → "Claude sessions…" (owner decision 2026-12-13): the project's past
 * Claude Code sessions, newest first, filtered as you type. Enter resumes one in a new terminal
 * (`claude --resume <id>` in the folder it started in), or goes to the terminal it runs in.
 */
export function ClaudeSessions({ project, onClose, onResume, onActivateTab }: Props) {
  const tabs = useWorkspace((s) => s.tabs);
  const [sessions, setSessions] = useState<ClaudeSessionInfo[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [now] = useState(() => Date.now());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    window.nterm.claude
      .sessions(project.path)
      .then((list) => alive && setSessions(list))
      .catch((e: unknown) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [project.path]);

  /** Claude session id -> the terminal it runs in now. */
  const openIn = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of tabs) {
      if (t.claudeSession && t.kind !== 'file' && t.kind !== 'diff') {
        m.set(t.claudeSession, t.id);
      }
    }
    return m;
  }, [tabs]);

  const items = useMemo(() => matchSessions(query, sessions ?? [], project.path), [query, sessions, project.path]);
  const current = Math.min(selected, Math.max(0, items.length - 1));
  const chosen = items[current]?.session;

  useEffect(() => {
    listRef.current?.querySelector('.quick-open-item.selected')?.scrollIntoView({ block: 'nearest' });
  }, [current, items]);

  const pick = (s: ClaudeSessionInfo | undefined): void => {
    if (!s) {
      return;
    }
    const tabId = openIn.get(s.id);
    if (!tabId && !s.cwdExists) {
      // Nowhere to resume it: the footer says why.
      return;
    }
    onClose();
    if (tabId) {
      onActivateTab(tabId);
    } else {
      onResume(s);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    const move = (d: number): void => {
      e.preventDefault();
      if (items.length > 0) {
        setSelected((current + d + items.length) % items.length);
      }
    };
    if (e.key === 'ArrowDown') {
      move(1);
    } else if (e.key === 'ArrowUp') {
      move(-1);
    } else if (e.key === 'PageDown') {
      move(Math.min(10, items.length - 1 - current) || 1);
    } else if (e.key === 'PageUp') {
      move(-Math.min(10, current) || -1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(chosen);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  let footer: ReactNode;
  if (chosen && openIn.has(chosen.id)) {
    footer = 'Already running in a terminal: Enter goes there.';
  } else if (chosen && !chosen.cwdExists) {
    footer = `Its folder no longer exists (${chosen.cwd}), so it cannot be resumed.`;
  } else {
    footer = (
      <>
        <kbd>Enter</kbd> resumes it in a new terminal (<code>claude --resume</code>) · <kbd>↑</kbd> <kbd>↓</kbd> move ·{' '}
        <kbd>Esc</kbd> close
      </>
    );
  }

  return (
    <div className="modal-backdrop quick-open-backdrop" onMouseDown={onClose}>
      <div className="quick-open" role="dialog" aria-label={`Claude sessions: ${project.name}`} onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="quick-open-input"
          autoFocus
          spellCheck={false}
          placeholder={`Claude sessions of ${project.name}: type to filter by title, branch or folder`}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
          aria-controls="claude-sessions-list"
          aria-activedescendant={items.length > 0 ? `claude-session-${current}` : undefined}
        />
        <div className="quick-open-list" id="claude-sessions-list" role="listbox" ref={listRef}>
          {items.map(({ session: s, match }, i) => {
            const tabId = openIn.get(s.id);
            const folder = sessionFolder(s.cwd, project.path);
            const detail = [
              sessionAge(s.modified, now),
              s.branch,
              folder,
              sessionSource(s.entrypoint),
              tabId ? 'open in a terminal' : s.cwdExists ? '' : 'folder gone',
            ].filter(Boolean);
            return (
              <div
                key={s.id}
                id={`claude-session-${i}`}
                role="option"
                aria-selected={i === current}
                aria-disabled={!tabId && !s.cwdExists}
                className={`quick-open-item${i === current ? ' selected' : ''}${!tabId && !s.cwdExists ? ' claude-session-gone' : ''}`}
                title={`${s.title ?? UNTITLED}\n${s.cwd}\nSession ${s.id}`}
                onMouseMove={() => i !== current && setSelected(i)}
                onClick={() => pick(s)}
              >
                <span className="quick-open-icon">{tabId ? '●' : '✳'}</span>
                <span className={`quick-open-label${s.title ? '' : ' claude-session-untitled'}`}>
                  <Highlight text={s.title ?? UNTITLED} indices={match.indices} />
                </span>
                <span className="quick-open-detail">{detail.join(' · ')}</span>
              </div>
            );
          })}
          {error !== undefined ? (
            <div className="quick-open-empty">Could not read Claude's sessions: {error}</div>
          ) : sessions === undefined ? (
            <div className="quick-open-empty">Loading sessions…</div>
          ) : sessions.length === 0 ? (
            <div className="quick-open-empty">No Claude Code sessions have run in {project.path} yet.</div>
          ) : (
            items.length === 0 && <div className="quick-open-empty">No matching session.</div>
          )}
        </div>
        <div className="quick-open-footer">{footer}</div>
      </div>
    </div>
  );
}
