/**
 * Fuzzy matching for Quick Open: the query's characters must appear in the text in order
 * (case-insensitive), like VS Code's Ctrl+P. Matches at the start of a word or right after the
 * previous match score higher, so "wsst" finds "workspace-store.ts" first.
 */
export interface FuzzyMatch {
  score: number;
  /** Positions in the text that matched (for highlighting). */
  indices: number[];
}

const SEPARATORS = new Set(['\\', '/', '.', '_', '-', ' ', '(', '[']);

function isWordStart(text: string, i: number): boolean {
  if (i === 0) {
    return true;
  }
  const prev = text[i - 1];
  if (SEPARATORS.has(prev)) {
    return true;
  }
  // camelCase: a capital right after a lower-case letter.
  const c = text[i];
  return c !== c.toLowerCase() && prev !== prev.toUpperCase();
}

/** Spaces are ignored and "/" counts as "\" (paths are shown with Windows separators). */
export function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, '').replace(/\//g, '\\').toLowerCase();
}

/**
 * One left-to-right pass. With `preferWordStart`, a character that does not continue the previous
 * match jumps ahead to its next word-start occurrence if there is one (the "s" of "Store").
 */
function pass(query: string, text: string, lower: string, preferWordStart: boolean): number[] | undefined {
  const indices: number[] = [];
  let from = 0;
  let prev = -2;
  for (const ch of query) {
    let at = lower.indexOf(ch, from);
    if (at < 0) {
      return undefined;
    }
    if (preferWordStart && at !== prev + 1 && !isWordStart(text, at)) {
      for (let j = lower.indexOf(ch, at + 1); j >= 0; j = lower.indexOf(ch, j + 1)) {
        if (isWordStart(text, j)) {
          at = j;
          break;
        }
      }
    }
    indices.push(at);
    prev = at;
    from = at + 1;
  }
  return indices;
}

function scoreOf(text: string, indices: number[]): number {
  let score = 0;
  let prev = -2;
  for (const at of indices) {
    score += 1;
    if (at === prev + 1) {
      score += 6;
    }
    if (isWordStart(text, at)) {
      score += 8;
    }
    prev = at;
  }
  // Among equal matches: shorter texts and earlier first matches first.
  return score - text.length * 0.01 - (indices[0] ?? 0) * 0.02;
}

/** Matches a normalized query (see normalizeQuery) against `text`. undefined = no match. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | undefined {
  if (query.length === 0) {
    return { score: 0, indices: [] };
  }
  if (query.length > text.length) {
    return undefined;
  }
  const lower = text.toLowerCase();
  // Jumping to word starts can use up characters the rest of the query needed: then fall back
  // to the plain left-most match. Keep whichever scores higher.
  const plain = pass(query, text, lower, false);
  if (!plain) {
    return undefined;
  }
  const words = pass(query, text, lower, true);
  const a = { score: scoreOf(text, plain), indices: plain };
  if (!words) {
    return a;
  }
  const b = { score: scoreOf(text, words), indices: words };
  return b.score > a.score ? b : a;
}
