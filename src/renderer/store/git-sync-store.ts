import { useEffect } from 'react';
import { create } from 'zustand';
import type { GitSync } from '../../shared/types';

/** Ahead/behind of every project's branch vs its remote, shown as a badge in the sidebar. */
interface GitSyncState {
  /** Keyed by lower-cased project folder; null = not a git repository. */
  byDir: Record<string, GitSync | null>;
  refresh(dir: string): Promise<void>;
}

const key = (dir: string): string => dir.toLowerCase();

export const useGitSync = create<GitSyncState>((set) => ({
  byDir: {},
  async refresh(dir) {
    let s: GitSync | null;
    try {
      s = await window.nterm.git.sync(dir);
    } catch {
      // Project removed meanwhile, git missing, …: show no badge.
      s = null;
    }
    set((st) => {
      const prev = st.byDir[key(dir)];
      if (prev === s || (prev && s && sameSync(prev, s))) {
        return st;
      }
      return { byDir: { ...st.byDir, [key(dir)]: s } };
    });
  },
}));

function sameSync(a: GitSync, b: GitSync): boolean {
  return (
    a.branch === b.branch &&
    a.upstream === b.upstream &&
    a.ahead === b.ahead &&
    a.behind === b.behind &&
    a.hasRemote === b.hasRemote
  );
}

export function useProjectSync(dir: string): GitSync | null | undefined {
  return useGitSync((st) => st.byDir[key(dir)]);
}

/**
 * Poll every project while the window has focus (and right away on focus). Main runs a silent
 * background fetch when one is due, so "behind" shows up without pressing Fetch.
 */
const POLL_MS = 15_000;

export function useGitSyncPolling(dirs: string[]): void {
  const joined = dirs.join('\n');
  useEffect(() => {
    const list = joined ? joined.split('\n') : [];
    const refreshAll = (): void => {
      for (const d of list) {
        void useGitSync.getState().refresh(d);
      }
    };
    refreshAll();
    const timer = setInterval(() => {
      if (document.hasFocus()) {
        refreshAll();
      }
    }, POLL_MS);
    window.addEventListener('focus', refreshAll);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refreshAll);
    };
  }, [joined]);
}

/** One-line description of the sync state, or undefined when there is nothing to say. */
export function describeSync(s: GitSync): string | undefined {
  if (!s.branch) {
    return undefined;
  }
  if (!s.upstream) {
    return s.hasRemote ? `Branch ${s.branch} is not published yet` : undefined;
  }
  const parts: string[] = [];
  if (s.ahead > 0) {
    parts.push(`${s.ahead} commit${s.ahead === 1 ? '' : 's'} to push`);
  }
  if (s.behind > 0) {
    parts.push(`${s.behind} commit${s.behind === 1 ? '' : 's'} to pull`);
  }
  return parts.length > 0 ? `${parts.join(', ')} (${s.upstream})` : undefined;
}
