import { useEffect, useRef, useState } from 'react';
import type { Project } from '../../shared/types';
import { KEYS } from '../lib/shortcuts';
import type { ClaudeContext } from '../store/claude-context-store';
import { describeActivity } from '../store/claude-status-store';
import type { ClaudeStatus } from '../store/claude-status-store';
import type { Tab } from '../store/workspace-store';
import { ClaudeContextBadge } from './ClaudeContextBadge';
import { ClaudeStatusIcon } from './ClaudeStatusIcon';

interface Props {
  tabs: Tab[];
  projects: Project[];
  /** tab id -> Claude's status (claude-status-store). */
  byTab: Record<string, ClaudeStatus>;
  /** tab id -> how full Claude's context is (claude-context-store). */
  contextByTab: Record<string, ClaudeContext>;
  activeTabId: string | undefined;
  onActivate(tabId: string): void;
  /** Dismissed without picking anything (Escape): give focus back to the terminal. */
  onClosed(): void;
}

function InboxIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.5 9.5 4 3.5h8l1.5 6M2.5 9.5v3h11v-3M2.5 9.5h3.2l.8 1.5h3l.8-1.5h3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ago(since: number, now: number): string {
  const s = Math.max(0, Math.round((now - since) / 1000));
  if (s < 60) {
    return `${s}s`;
  }
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const SECTIONS: { state: ClaudeStatus['state']; title: string }[] = [
  { state: 'waiting', title: 'Waiting for you' },
  { state: 'done', title: 'Finished' },
  { state: 'working', title: 'Working' },
];

/**
 * Every terminal running Claude, in one place (owner decision 2026-12-06): waiting for you
 * (longest first), finished but not seen yet, then working. The badge counts the first two.
 */
export function ClaudeInbox({ tabs, projects, byTab, contextByTab, activeTabId, onActivate, onClosed }: Props) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 5000);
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
      clearInterval(timer);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [open, onClosed]);

  const rows = tabs
    .filter((t) => byTab[t.id])
    .map((t) => ({ tab: t, status: byTab[t.id], project: projects.find((p) => p.id === t.projectId) }));
  const waiting = rows.filter((r) => r.status.state === 'waiting').length;
  const done = rows.filter((r) => r.status.state === 'done').length;
  const count = waiting + done;
  const label =
    count === 0
      ? 'Claude: nothing needs you'
      : `Claude: ${[waiting && `${waiting} waiting for you`, done && `${done} finished`].filter(Boolean).join(', ')}`;

  return (
    <div ref={ref} className="app-menu claude-inbox">
      <button
        className={`app-menu-button${open ? ' open' : ''}${count > 0 ? ' has-items' : ''}`}
        title={`${label} (${KEYS.nextAttention}: go to the next one)`}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setNow(Date.now());
          setOpen((o) => !o);
        }}
      >
        <InboxIcon />
        {count > 0 && <span className={`claude-inbox-badge${waiting > 0 ? ' waiting' : ''}`}>{count}</span>}
      </button>
      {open && (
        <div className="app-menu-dropdown context-menu claude-inbox-dropdown" role="menu">
          {rows.length === 0 && <div className="claude-inbox-empty">No terminal is running Claude right now.</div>}
          {SECTIONS.map(({ state, title }) => {
            const items = rows
              .filter((r) => r.status.state === state)
              .sort((a, b) => a.status.since - b.status.since);
            if (items.length === 0) {
              return null;
            }
            return (
              <div key={state} className="claude-inbox-section">
                <div className="claude-inbox-heading">{title}</div>
                {items.map(({ tab, status, project }) => (
                  <button
                    key={tab.id}
                    role="menuitem"
                    className={`context-menu-item claude-inbox-item${tab.id === activeTabId ? ' active' : ''}`}
                    onClick={() => {
                      setOpen(false);
                      onActivate(tab.id);
                    }}
                  >
                    <ClaudeStatusIcon status={status} />
                    <span className="claude-inbox-text">
                      <span className="claude-inbox-title">
                        {project ? `${project.name} · ` : ''}
                        {tab.title}
                      </span>
                      {status.state === 'waiting' && status.detail && (
                        <span className="claude-inbox-detail">{status.detail}</span>
                      )}
                      {status.state === 'working' && status.activity && (
                        <span className="claude-inbox-detail">{describeActivity(status.activity)}</span>
                      )}
                    </span>
                    <ClaudeContextBadge context={contextByTab[tab.id]} />
                    <span className="context-menu-hint">{ago(status.since, now)}</span>
                  </button>
                ))}
              </div>
            );
          })}
          <div className="context-menu-separator" />
          <div className="claude-inbox-footer">
            <kbd>{KEYS.nextAttention}</kbd> next terminal that needs you
          </div>
        </div>
      )}
    </div>
  );
}
