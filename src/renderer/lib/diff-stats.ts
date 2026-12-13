import { presentableDiff } from '@codemirror/merge';

export interface DiffStats {
  /** Lines in the new text that are new or changed. */
  added: number;
  /** Lines in the old text that are gone or changed. */
  removed: number;
}

/** Start offset of every line. */
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return starts;
}

/** 0-based line of an offset (binary search). */
function lineAt(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

/** Lines touched by the ranges [from, to) of one side, each line counted once. */
function touchedLines(text: string, ranges: [number, number][]): number {
  const starts = lineStarts(text);
  const lines = new Set<number>();
  for (const [from, to] of ranges) {
    if (to <= from) {
      continue;
    }
    // A range that ends right after a line break does not touch the next line.
    const last = lineAt(starts, to - 1);
    for (let l = lineAt(starts, from); l <= last; l++) {
      lines.add(l);
    }
  }
  return lines.size;
}

/** "+added −removed" lines between two texts, like the counts in a git diff summary. */
export function diffStats(original: string, modified: string): DiffStats {
  if (original === modified) {
    return { added: 0, removed: 0 };
  }
  const changes = presentableDiff(original, modified);
  return {
    added: touchedLines(
      modified,
      changes.map((c) => [c.fromB, c.toB]),
    ),
    removed: touchedLines(
      original,
      changes.map((c) => [c.fromA, c.toA]),
    ),
  };
}
