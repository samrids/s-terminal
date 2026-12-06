import { create } from 'zustand';
import type { ClaudeEditEvent } from '../../shared/types';
import { notifyClaude, isWatching } from '../lib/claude-notify';
import { useClaudeEdits } from './claude-edits-store';

/**
 * What Claude is doing in a terminal (owner decision 2026-12-05, like Claude Code's agent view):
 * working = a turn is running, waiting = Claude asks for permission / a question, done = the turn
 * finished while you weren't looking at that terminal (cleared when you look).
 */
export type ClaudeState = 'working' | 'waiting' | 'done';

export interface ClaudeStatus {
  state: ClaudeState;
  /** waiting: what Claude needs, e.g. "Claude needs your permission to use Bash". */
  detail?: string;
  /** When this state started (ms). */
  since: number;
}

interface ClaudeStatusState {
  /** tab id -> status (missing = Claude idle or not running). */
  byTab: Record<string, ClaudeStatus>;
  handle(e: ClaudeEditEvent): void;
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
      switch (e.phase) {
        case 'prompt':
        case 'pre':
        case 'post':
          if (cur?.state !== 'working') {
            put(tabId, { state: 'working', since: now });
          }
          break;
        case 'attention': {
          const detail = describeWaiting(e);
          put(tabId, { state: 'waiting', detail, since: now });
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

    input(sessionId, data) {
      const tabId = tabOf(sessionId);
      if (tabId && get().byTab[tabId]?.state === 'waiting' && isAnswer(data)) {
        lastOutput.set(sessionId, Date.now());
        put(tabId, { state: 'working', since: Date.now() });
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
