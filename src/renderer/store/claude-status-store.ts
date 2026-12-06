import { create } from 'zustand';
import type { ClaudeActivityEvent, ClaudeEditEvent } from '../../shared/types';
import { notifyClaude, isWatching } from '../lib/claude-notify';
import { basename } from '../lib/fs-watch';
import { useClaudeEdits } from './claude-edits-store';

/**
 * What Claude is doing in a terminal (owner decision 2026-12-05, like Claude Code's agent view):
 * working = a turn is running, waiting = Claude asks for permission / a question, done = the turn
 * finished while you weren't looking at that terminal (cleared when you look).
 */
export type ClaudeState = 'working' | 'waiting' | 'done';

/**
 * What Claude is doing right now (owner decision 2026-12-06): the running tool, read by main
 * from the end of Claude's transcript (src-tauri/src/claude_activity.rs), or an Edit/Write from the hook.
 */
export interface ClaudeActivity {
  /** undefined = Claude is thinking / writing (no tool running). */
  tool?: string;
  /** e.g. the file name, or Claude's description of a shell command. */
  subject?: string;
  /** Other tools running at the same time. */
  more: number;
}

export interface ClaudeStatus {
  state: ClaudeState;
  /** waiting: what Claude needs, e.g. "Claude needs your permission to use Bash". */
  detail?: string;
  /** When this state started (ms). */
  since: number;
  /** working / waiting: what Claude is doing (or about to do). */
  activity?: ClaudeActivity;
}

const THINKING: ClaudeActivity = { more: 0 };

/** "Bash · Run the tests", "Read · App.tsx +2", "Thinking…" */
export function describeActivity(a: ClaudeActivity): string {
  if (!a.tool) {
    return 'Thinking…';
  }
  const what = a.subject ? `${a.tool} · ${a.subject}` : a.tool;
  return a.more > 0 ? `${what} +${a.more}` : what;
}

interface ClaudeStatusState {
  /** tab id -> status (missing = Claude idle or not running). */
  byTab: Record<string, ClaudeStatus>;
  handle(e: ClaudeEditEvent): void;
  /** Main read what Claude is doing from its transcript. */
  activity(e: ClaudeActivityEvent): void;
  /** The user typed into a terminal (answers a permission prompt / question). */
  input(sessionId: string, data: string): void;
  /** The terminal printed something (Claude's spinner keeps printing while a turn runs). */
  output(sessionId: string): void;
  /** The user is looking at this tab: a "done" mark has been seen. */
  seen(tabId: string): void;
  /** The tab closed. */
  remove(tabId: string): void;
}

/**
 * Esc / Ctrl+C interrupts a turn without a Stop hook. While a turn runs, Claude Code redraws its
 * spinner and timer all the time, so a terminal silent for this long is no longer working.
 */
const SILENT_MS = 20_000;
/** session id -> last PTY output (ms). Not state: it changes on every chunk of output. */
const lastOutput = new Map<string, number>();

const ESC = '\u001b';
/** Typed input that answers a prompt: not just focus reports (ESC[I / ESC[O) or mouse reports. */
function isAnswer(data: string): boolean {
  const rest = data.split(`${ESC}[I`).join('').split(`${ESC}[O`).join('');
  return rest.length > 0 && !rest.startsWith(`${ESC}[<`) && !rest.startsWith(`${ESC}[M`);
}

/** Notification types forwarded by the hook (src-tauri/src/claude_hook.rs), when Claude sent no text. */
const WAITING_TEXT: Record<string, string> = {
  permission_prompt: 'Claude needs your permission',
  elicitation_dialog: 'Claude is asking you a question',
  elicitation_url_dialog: 'Claude asks you to open a link',
  quota_auto_resume_stale: 'Usage limit reset: press Enter to continue',
};

function describeWaiting(e: ClaudeEditEvent): string {
  if (e.text) {
    return e.text;
  }
  if (e.detail) {
    // A notification type, or (PermissionRequest) the tool asking for permission.
    return WAITING_TEXT[e.detail] ?? `Claude needs your permission to use ${e.detail}`;
  }
  return 'Claude is waiting for your input';
}

export const useClaudeStatus = create<ClaudeStatusState>((set, get) => {
  const put = (tabId: string, status: ClaudeStatus | undefined): void => {
    const byTab = { ...get().byTab };
    if (status) {
      byTab[tabId] = status;
    } else {
      delete byTab[tabId];
    }
    set({ byTab });
  };
  const tabOf = (sessionId: string): string | undefined => useClaudeEdits.getState().sessionTab[sessionId];

  return {
    byTab: {},

    handle(e) {
      const tabId = tabOf(e.sessionId);
      if (!tabId) {
        return;
      }
      const now = Date.now();
      lastOutput.set(e.sessionId, now);
      const cur = get().byTab[tabId];
      const since = cur?.state === 'working' ? cur.since : now;
      switch (e.phase) {
        case 'prompt':
          put(tabId, { state: 'working', since, activity: THINKING });
          break;
        case 'pre':
        case 'post': {
          // An edit is about to happen: show it before the transcript says so.
          const activity: ClaudeActivity | undefined =
            e.phase === 'pre' && e.tool && e.path ? { tool: e.tool, subject: basename(e.path), more: 0 } : cur?.activity;
          if (cur?.state !== 'working' || activity !== cur.activity) {
            put(tabId, { state: 'working', since, activity });
          }
          break;
        }
        case 'attention': {
          const detail = describeWaiting(e);
          put(tabId, { state: 'waiting', detail, since: now, activity: cur?.activity });
          if (cur?.state !== 'waiting') {
            notifyClaude(tabId, 'waiting', detail);
          }
          break;
        }
        case 'stop':
          if (isWatching(tabId)) {
            put(tabId, undefined);
          } else {
            put(tabId, { state: 'done', since: now });
            notifyClaude(tabId, 'done');
          }
          break;
        case 'end':
          put(tabId, undefined);
          break;
      }
    },

    activity(e) {
      const tabId = tabOf(e.sessionId);
      const cur = tabId ? get().byTab[tabId] : undefined;
      // Only while Claude works or waits: a late report after Stop (or an interrupt) is dropped.
      if (!tabId || !cur || cur.state === 'done') {
        return;
      }
      const activity: ClaudeActivity = { more: e.more };
      if (e.tool) {
        activity.tool = e.tool;
      }
      if (e.subject) {
        activity.subject = e.subject;
      }
      put(tabId, { ...cur, activity });
    },

    input(sessionId, data) {
      const tabId = tabOf(sessionId);
      const cur = tabId ? get().byTab[tabId] : undefined;
      if (tabId && cur?.state === 'waiting' && isAnswer(data)) {
        lastOutput.set(sessionId, Date.now());
        put(tabId, { state: 'working', since: Date.now(), activity: cur.activity });
      }
    },

    output(sessionId) {
      lastOutput.set(sessionId, Date.now());
    },

    seen(tabId) {
      if (get().byTab[tabId]?.state === 'done') {
        put(tabId, undefined);
      }
    },

    remove(tabId) {
      if (get().byTab[tabId]) {
        put(tabId, undefined);
      }
    },
  };
});

let started = false;
/** Start following Claude's hook events (once). */
export function startClaudeStatus(): void {
  if (started) {
    return;
  }
  started = true;
  window.nterm.claude.onEdit((e) => useClaudeStatus.getState().handle(e));
  window.nterm.claude.onActivity((e) => useClaudeStatus.getState().activity(e));
  setInterval(() => {
    const { byTab } = useClaudeStatus.getState();
    const { tabSession } = useClaudeEdits.getState();
    const now = Date.now();
    for (const [tabId, s] of Object.entries(byTab)) {
      const session = tabSession[tabId];
      if (s.state !== 'working' || !session) {
        continue;
      }
      if (now - (lastOutput.get(session) ?? s.since) > SILENT_MS && now - s.since > SILENT_MS) {
        useClaudeStatus.getState().remove(tabId);
      }
    }
  }, 5000);
}

/**
 * Terminals that need you, most urgent first: waiting for you (longest waiting first), then
 * finished and not seen yet (oldest first). Only tabs in `tabIds` (tabs that still exist).
 */
export function attentionQueue(byTab: Record<string, ClaudeStatus>, tabIds: ReadonlySet<string>): string[] {
  const rank = (s: ClaudeStatus): number => (s.state === 'waiting' ? 0 : 1);
  return Object.entries(byTab)
    .filter(([id, s]) => tabIds.has(id) && s.state !== 'working')
    .sort(([, a], [, b]) => rank(a) - rank(b) || a.since - b.since)
    .map(([id]) => id);
}

/**
 * The terminal Ctrl+Shift+J goes to: the first in the queue, or (when you are already on one of
 * them) the one after it. undefined = nothing else needs you.
 */
export function nextAttention(queue: string[], activeId: string | undefined): string | undefined {
  const i = activeId ? queue.indexOf(activeId) : -1;
  if (i === -1) {
    return queue[0];
  }
  const next = queue[(i + 1) % queue.length];
  return next === activeId ? undefined : next;
}

/** The most urgent status among some tabs (for a project header): waiting > done > working. */
export function summarize(statuses: (ClaudeStatus | undefined)[]): ClaudeStatus | undefined {
  const rank: Record<ClaudeState, number> = { waiting: 3, done: 2, working: 1 };
  let best: ClaudeStatus | undefined;
  for (const s of statuses) {
    if (s && (!best || rank[s.state] > rank[best.state])) {
      best = s;
    }
  }
  return best;
}
