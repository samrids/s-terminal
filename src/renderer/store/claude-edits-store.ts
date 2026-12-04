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
  /** Files Claude is about to edit / editing / asking permission for (newest last). */
  editing: string[];
  /** Files Claude edited, most recent first. */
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
    set({ sessionTab: st, tabSession: ts, byTab: bt });
  },

  clear(tabId) {
    const session = get().tabSession[tabId];
    if (session) {
      window.nterm.claude.forget(session);
    }
    const bt = { ...get().byTab };
    delete bt[tabId];
    set({ byTab: bt });
  },

  handle(e) {
    const tabId = get().sessionTab[e.sessionId];
    if (!tabId) {
      return;
    }
    const cur = get().byTab[tabId] ?? EMPTY;
    let next: TabEdits = cur;
    if (e.phase === 'stop') {
      if (cur.editing.length === 0) {
        return;
      }
      next = { ...cur, editing: [] };
    } else if (e.path) {
      const path = e.path;
      const editing = cur.editing.filter((p) => !same(p, path));
      if (e.phase === 'pre') {
        next = { ...cur, editing: [...editing, path] };
      } else {
        const prev = cur.files.find((f) => same(f.path, path));
        const files = [
          { path, count: (prev?.count ?? 0) + 1, at: Date.now() },
          ...cur.files.filter((f) => !same(f.path, path)),
        ];
        next = { editing, files };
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
