import type { ClaudeSessionInfo } from '../../shared/types';
import { fuzzyMatch, normalizeQuery } from './fuzzy';
import type { FuzzyMatch } from './fuzzy';

/**
 * Past Claude sessions of a project (owner decision 2026-12-13): right-click a project → "Claude
 * sessions…" lists them (newest first, from src-tauri/src/claude_sessions.rs) and Enter resumes
 * one in a new terminal with `claude --resume <id>`, in the folder it started in.
 */

export const UNTITLED = 'Untitled session';

/** Typed first in Quick Open (Ctrl+P): search the Claude sessions of every project. */
export const SESSION_PREFIX = '@';

/** The query after `@`, or undefined when Quick Open is not searching sessions. */
export function sessionQuery(raw: string): string | undefined {
  const t = raw.trimStart();
  return t.startsWith(SESSION_PREFIX) ? t.slice(SESSION_PREFIX.length) : undefined;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date. */
export function sessionAge(modified: number, now: number): string {
  const min = Math.floor(Math.max(0, now - modified) / 60_000);
  if (min < 1) {
    return 'just now';
  }
  if (min < 60) {
    return `${min} min ago`;
  }
  const h = Math.floor(min / 60);
  if (h < 24) {
    return `${h} h ago`;
  }
  const startOfDay = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(modified)) / 86_400_000);
  if (days <= 1) {
    return 'yesterday';
  }
  if (days < 7) {
    return `${days} days ago`;
  }
  const d = new Date(modified);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('en-GB', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The session's folder relative to the project ("" = the project folder itself). */
export function sessionFolder(cwd: string, projectPath: string): string {
  const root = projectPath.replace(/[\\/]+$/, '');
  const dir = cwd.replace(/[\\/]+$/, '');
  if (dir.toLowerCase() === root.toLowerCase()) {
    return '';
  }
  return dir.toLowerCase().startsWith(`${root.toLowerCase()}\\`) ? dir.slice(root.length + 1) : dir;
}

/** Where the session ran, when it was not the CLI. */
export function sessionSource(entrypoint: string | null): string {
  if (entrypoint === 'claude-vscode') {
    return 'VS Code';
  }
  if (entrypoint === 'claude-desktop') {
    return 'Claude app';
  }
  return '';
}

export interface SessionMatch {
  session: ClaudeSessionInfo;
  /** Matched positions in the title (empty when the branch or folder matched). */
  match: FuzzyMatch;
}

/** Sessions matching the query (title, then branch and folder), best first; all, newest first, when empty. */
export function matchSessions(query: string, sessions: readonly ClaudeSessionInfo[], projectPath: string): SessionMatch[] {
  const q = normalizeQuery(query);
  const out: SessionMatch[] = [];
  for (const session of sessions) {
    const inTitle = fuzzyMatch(q, session.title ?? UNTITLED);
    if (inTitle) {
      out.push({ session, match: inTitle });
      continue;
    }
    const other = [session.branch ?? '', sessionFolder(session.cwd, projectPath), session.id]
      .map((t) => (t ? fuzzyMatch(q, t) : undefined))
      .find((m) => m !== undefined);
    if (other) {
      out.push({ session, match: { score: other.score - 10, indices: [] } });
    }
  }
  // Stable sort: equal scores stay newest first.
  return q.length === 0 ? out : out.sort((a, b) => b.match.score - a.match.score);
}

export interface ProjectSessions<P extends { name: string; path: string }> {
  project: P;
  sessions: readonly ClaudeSessionInfo[];
}

/**
 * Quick Open's `@`: sessions of every project. Without a query, the newest first; with one, the
 * best match first (title, then branch / folder / id, then the project's name).
 */
export function matchAllSessions<P extends { name: string; path: string }>(
  query: string,
  all: readonly ProjectSessions<P>[],
  max: number,
): (SessionMatch & { project: P })[] {
  const q = normalizeQuery(query);
  const out: (SessionMatch & { project: P })[] = [];
  for (const { project, sessions } of all) {
    const found = new Set<string>();
    for (const m of matchSessions(query, sessions, project.path)) {
      found.add(m.session.id);
      out.push({ ...m, project });
    }
    const inProject = q.length > 0 ? fuzzyMatch(q, project.name) : undefined;
    if (inProject) {
      for (const session of sessions) {
        if (!found.has(session.id)) {
          out.push({ session, project, match: { score: inProject.score - 20, indices: [] } });
        }
      }
    }
  }
  out.sort((a, b) => (q.length === 0 ? 0 : b.match.score - a.match.score) || b.session.modified - a.session.modified);
  return out.slice(0, max);
}
