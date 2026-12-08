/**
 * Snippets (owner decision 2026-12-08): text pasted into the active terminal from Quick Open
 * (Ctrl+P, then `>`). A project's own snippets come before the global ones. Pure logic only; the
 * lists live in the config (global) and on each project.
 */
import { SNIPPET_LIMITS } from '../../shared/types';
import type { Snippet } from '../../shared/types';
import { fuzzyMatch } from './fuzzy';
import type { FuzzyMatch } from './fuzzy';

/** Typed first in Quick Open to search snippets instead of terminals, projects and files. */
export const SNIPPET_PREFIX = '>';

/** The snippet search text when `raw` starts with `>`, else undefined. */
export function snippetQuery(raw: string): string | undefined {
  const t = raw.trimStart();
  return t.startsWith(SNIPPET_PREFIX) ? t.slice(SNIPPET_PREFIX.length) : undefined;
}

export function newSnippet(): Snippet {
  return { id: crypto.randomUUID(), name: '', text: '' };
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
}

/**
 * What is saved (main checks the same): entries without text are dropped, names are trimmed and
 * default to the text's first line, and everything is cut to SNIPPET_LIMITS.
 */
export function cleanSnippets(list: readonly Snippet[]): Snippet[] {
  const out: Snippet[] = [];
  const seen = new Set<string>();
  for (const s of list) {
    const text = [...s.text].slice(0, SNIPPET_LIMITS.text).join('');
    if (text.trim() === '' || seen.has(s.id)) {
      continue;
    }
    seen.add(s.id);
    const name = [...(s.name.trim() || firstLine(text))].slice(0, SNIPPET_LIMITS.name).join('');
    out.push(s.run ? { id: s.id, name, text, run: true } : { id: s.id, name, text });
    if (out.length === SNIPPET_LIMITS.count) {
      break;
    }
  }
  return out;
}

/** One line for lists: the text's first line, "…" when there is more. */
export function snippetPreview(text: string, max = 80): string {
  const lines = text.trim().split(/\r?\n/);
  const first = lines[0]?.trim() ?? '';
  const more = lines.length > 1;
  if (first.length > max) {
    return `${first.slice(0, max - 1)}…`;
  }
  return more ? `${first} …` : first;
}

export interface SnippetSource {
  /** The project's name for its own snippets; undefined = global. */
  project?: string;
  snippets: readonly Snippet[];
}

export interface SnippetItem {
  snippet: Snippet;
  project?: string;
  /** Highlights refer to the name; a match in the text only has no indices. */
  match: FuzzyMatch;
}

const MAX_SNIPPETS = 50;

/**
 * Snippets for a query (what follows `>`): nothing typed = all, in source order; else fuzzy
 * matches in the name, best first, then snippets whose text contains the query (ties keep source
 * order). Unlike file search, "/" stays "/" (Claude Code's /commands).
 */
export function matchSnippets(query: string, sources: readonly SnippetSource[]): SnippetItem[] {
  const q = query.replace(/\s+/g, '').toLowerCase();
  const phrase = query.trim().toLowerCase();
  const items: SnippetItem[] = [];
  for (const src of sources) {
    for (const snippet of src.snippets) {
      if (q.length === 0) {
        items.push({ snippet, project: src.project, match: { score: 0, indices: [] } });
        continue;
      }
      const inName = fuzzyMatch(q, snippet.name);
      const match = inName ?? (snippet.text.toLowerCase().includes(phrase) ? { score: -1000, indices: [] } : undefined);
      if (match) {
        items.push({ snippet, project: src.project, match });
      }
    }
  }
  if (q.length === 0) {
    return items;
  }
  return items.sort((a, b) => b.match.score - a.match.score).slice(0, MAX_SNIPPETS);
}
