import { useMemo } from 'react';
import { create } from 'zustand';
import type { ClaudeEditEvent } from '../../shared/types';

/** One file Claude edited in a terminal. */
export interface EditedFile {
  path: string;
  /** Number of completed edits. */
  count: number;
  /** Time of the last completed edit (ms). */
  at: number;
}

export interface TabEdits {
  /**
   * Files Claude is about to edit / asking permission for, or changed in this turn (blinking
   * until Claude finishes, at least EDITED_LINGER_MS). Newest last.
   */
  editing: string[];
  /** Files Claude changed since the last prompt, most recent first. */
  files: EditedFile[];
}

interface ClaudeEditsState {
  /** PTY session id -> tab id. */
  sessionTab: Record<string, string>;
  /** tab id -> PTY session id. */
  tabSession: Record<string, string>;
  byTab: Record<string, TabEdits>;
  /** A terminal tab started its shell. */
  register(tabId: string, sessionId: string): void;
  /** The tab closed (or its shell exited for good). */
  unregister(tabId: string): void;
  /** Empty the tab's list (the next edit of a file starts a new "before" copy). */
  clear(tabId: string): void;
  handle(e: ClaudeEditEvent): void;
}

const EMPTY: TabEdits = { editing: [], files: [] };
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * A changed file keeps blinking until Claude finishes its turn, and at least this long (with
 * edits auto-accepted, an edit takes only milliseconds).
 */
const EDITED_LINGER_MS = 4000;
/** Tabs where Claude is working (between a prompt or an edit and Stop). */
const activeTurns = new Set<string>();
/** "<tabId>|<lowercased path>" -> timer that ends the linger. */
const lingerTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lingerKey = (tabId: string, path: string): string => `${tabId}|${path.toLowerCase()}`;

function cancelLinger(key: string): void {
  const timer = lingerTimers.get(key);
  if (timer !== undefined) {
    clearTimeout(timer);
    lingerTimers.delete(key);
  }
}

function cancelTabLingers(tabId: string): void {
  for (const key of [...lingerTimers.keys()]) {
    if (key.startsWith(`${tabId}|`)) {
      cancelLinger(key);
    }
  }
}

export const useClaudeEdits = create<ClaudeEditsState>((set, get) => ({
  sessionTab: {},
  tabSession: {},
  byTab: {},

  register(tabId, sessionId) {
    const { sessionTab, tabSession } = get();
    const old = tabSession[tabId];
    const nextSessionTab = { ...sessionTab, [sessionId]: tabId };
    if (old && old !== sessionId) {
      delete nextSessionTab[old];
      window.nterm.claude.forget(old);
    }
    set({ sessionTab: nextSessionTab, tabSession: { ...tabSession, [tabId]: sessionId } });
  },

  unregister(tabId) {
    const { sessionTab, tabSession, byTab } = get();
    const session = tabSession[tabId];
    if (!session && !byTab[tabId]) {
      return;
    }
    const st = { ...sessionTab };
    const ts = { ...tabSession };
    const bt = { ...byTab };
    if (session) {
      delete st[session];
      window.nterm.claude.forget(session);
    }
    delete ts[tabId];
    delete bt[tabId];
    cancelTabLingers(tabId);
    activeTurns.delete(tabId);
    set({ sessionTab: st, tabSession: ts, byTab: bt });
  },

  clear(tabId) {
    const session = get().tabSession[tabId];
    if (session) {
      window.nterm.claude.forget(session);
    }
    const bt = { ...get().byTab };
    delete bt[tabId];
    cancelTabLingers(tabId);
    set({ byTab: bt });
  },

  handle(e) {
    const tabId = get().sessionTab[e.sessionId];
    if (!tabId) {
      return;
    }
    if (e.phase === 'prompt') {
      // A new prompt starts a new turn: the list shows only what Claude changes from now on
      // (owner decision 2026-12-04). Also ends anything stuck (denied permission, interrupt).
      // (The backend already dropped this session's "before" copies when the prompt arrived.)
      activeTurns.add(tabId);
      cancelTabLingers(tabId);
      const bt = { ...get().byTab };
      delete bt[tabId];
      set({ byTab: bt });
      return;
    }
    const cur = get().byTab[tabId] ?? EMPTY;
    let next: TabEdits = cur;
    if (e.phase === 'stop') {
      // Claude finished: stop blinking, except files changed in the last few seconds (they
      // stop when their timer ends). Edits that never finished are dropped.
      activeTurns.delete(tabId);
      const editing = cur.editing.filter((p) => lingerTimers.has(lingerKey(tabId, p)));
      if (editing.length === cur.editing.length) {
        return;
      }
      next = { ...cur, editing };
    } else if (e.path) {
      activeTurns.add(tabId);
      const path = e.path;
      const key = lingerKey(tabId, path);
      cancelLinger(key);
      const editing = cur.editing.filter((p) => !same(p, path));
      if (e.phase === 'pre') {
        next = { ...cur, editing: [...editing, path] };
      } else {
        const prev = cur.files.find((f) => same(f.path, path));
        const files = [
          { path, count: (prev?.count ?? 0) + 1, at: Date.now() },
          ...cur.files.filter((f) => !same(f.path, path)),
        ];
        // Keeps blinking while Claude works (at least EDITED_LINGER_MS, so a fast edit is seen).
        next = { editing: [...editing, path], files };
        lingerTimers.set(
          key,
          setTimeout(() => {
            lingerTimers.delete(key);
            const now = get().byTab[tabId];
            if (now && !activeTurns.has(tabId)) {
              set({ byTab: { ...get().byTab, [tabId]: { ...now, editing: now.editing.filter((p) => !same(p, path)) } } });
            }
          }, EDITED_LINGER_MS),
        );
      }
    }
    set({ byTab: { ...get().byTab, [tabId]: next } });
  },
}));

let started = false;
/** Start listening to the hook's events (once). */
export function startClaudeEdits(): void {
  if (started) {
    return;
  }
  started = true;
  window.nterm.claude.onEdit((e) => useClaudeEdits.getState().handle(e));
}

/** lowercased path -> 'editing' | 'edited', over every terminal (for the file tree). */
export function useClaudeFileMarks(): Map<string, 'editing' | 'edited'> {
  const byTab = useClaudeEdits((s) => s.byTab);
  return useMemo(() => {
    const marks = new Map<string, 'editing' | 'edited'>();
    for (const t of Object.values(byTab)) {
      for (const f of t.files) {
        marks.set(f.path.toLowerCase(), 'edited');
      }
    }
    for (const t of Object.values(byTab)) {
      for (const p of t.editing) {
        marks.set(p.toLowerCase(), 'editing');
      }
    }
    return marks;
  }, [byTab]);
}
