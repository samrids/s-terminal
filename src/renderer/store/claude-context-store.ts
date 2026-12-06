import { create } from 'zustand';
import type { ClaudeContextEvent } from '../../shared/types';
import { useClaudeEdits } from './claude-edits-store';

/** How full Claude's context is in a terminal (owner decision 2026-12-06). */
export interface ClaudeContext {
  tokens: number;
  window: number;
  model?: string;
}

interface ClaudeContextState {
  /** tab id -> context (missing = unknown / Claude not running). */
  byTab: Record<string, ClaudeContext>;
  handle(e: ClaudeContextEvent): void;
  /** The tab closed. */
  remove(tabId: string): void;
}

export const useClaudeContext = create<ClaudeContextState>((set, get) => ({
  byTab: {},

  handle(e) {
    const tabId = useClaudeEdits.getState().sessionTab[e.sessionId];
    if (!tabId) {
      return;
    }
    const byTab = { ...get().byTab };
    if (e.tokens !== null && e.window !== null && e.window > 0) {
      const next: ClaudeContext = { tokens: e.tokens, window: e.window };
      if (e.model) {
        next.model = e.model;
      }
      byTab[tabId] = next;
    } else if (byTab[tabId]) {
      delete byTab[tabId];
    } else {
      return;
    }
    set({ byTab });
  },

  remove(tabId) {
    if (get().byTab[tabId]) {
      const byTab = { ...get().byTab };
      delete byTab[tabId];
      set({ byTab });
    }
  },
}));

let started = false;
/** Start following main's context reports (once). */
export function startClaudeContext(): void {
  if (started) {
    return;
  }
  started = true;
  window.nterm.claude.onContext((e) => useClaudeContext.getState().handle(e));
}

/** Percent of the window in use (0-100, rounded). */
export function contextPercent(c: ClaudeContext): number {
  return Math.min(100, Math.round((c.tokens / c.window) * 100));
}

/** 12.3k / 268k / 1M */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (n >= 10_000) {
    return `${Math.round(n / 1000)}k`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}k`;
  }
  return String(n);
}

export function describeContext(c: ClaudeContext): string {
  const pct = contextPercent(c);
  const model = c.model ? ` · ${c.model}` : '';
  const hint = pct >= 70 ? '\nRun /compact in Claude to free some of it.' : '';
  return `Claude context: ${formatTokens(c.tokens)} of ${formatTokens(c.window)} tokens (${pct}%)${model}${hint}`;
}
