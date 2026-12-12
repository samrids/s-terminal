import type { IBufferCell, IDecoration, IMarker, Terminal } from '@xterm/xterm';
import { fromDisplay } from './thai-display';

/**
 * Quick Select (owner decision 2026-12-12; WezTerm's Quick Select, Kitty's hints): Ctrl+Shift+Space
 * labels every URL, path, git hash, UUID, IP address and long number on screen with one or two
 * letters. Typing a label copies that text; Shift + the label pastes it into the terminal (e.g. a
 * commit hash into a command or into Claude's input). Esc or any other key cancels.
 */

export interface QuickMatch {
  start: number;
  end: number;
  text: string;
}

/** In priority order: where two overlap, the earlier pattern wins (a URL holds a path). */
const PATTERNS: RegExp[] = [
  // URLs
  /\bhttps?:\/\/[^\s<>"'`]+/g,
  // Windows absolute paths
  /\b[A-Za-z]:[\\/][^\s"'<>|*?]+/g,
  // UUIDs
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g,
  // Relative paths with at least one separator: src/app.ts, .\build.ps1, ~/x/y
  /(?<![\w.~@\\/-])(?:~|\.{1,2})?[\w.@-]*[\\/][\w.@-]+(?:[\\/][\w.@-]+)*[\\/]?/g,
  // IPv4 with an optional port
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g,
  // Git hashes (7-40 hex digits)
  /\b[0-9a-f]{7,40}\b/g,
  // Numbers of 4+ digits
  /\b\d{4,}\b/g,
];

/** Trailing characters that end a sentence rather than a URL or path. */
const TRAILING = /[.,;:!?)\]}'"]+$/;

/** Every selectable piece of one logical line, in order, without overlaps. */
export function findQuickMatches(text: string): QuickMatch[] {
  const taken: QuickMatch[] = [];
  for (const re of PATTERNS) {
    for (const m of text.matchAll(re)) {
      let value = m[0];
      // "(see src/app.ts)." keeps its brackets out, but a URL's own (...) stays when balanced.
      while (TRAILING.test(value)) {
        const last = value[value.length - 1];
        if (last === ')' && (value.match(/\(/g)?.length ?? 0) >= (value.match(/\)/g)?.length ?? 0)) {
          break;
        }
        value = value.slice(0, -1);
      }
      const start = m.index;
      const end = start + value.length;
      // A bare separator ("/", "a/") is not worth a label.
      if (value.replace(/[\\/.~]/g, '').length < 2) {
        continue;
      }
      if (!taken.some((t) => start < t.end && end > t.start)) {
        taken.push({ start, end, text: value });
      }
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/** WezTerm's default alphabet: home row first, then the keys around it. */
export const LABEL_ALPHABET = 'asdfqwerzxcvjklmiuopghtybn';

/**
 * `count` labels, none a prefix of another: single letters while they last, else two letters
 * for every match (so typing one letter never picks a match too early).
 */
export function quickLabels(count: number): string[] {
  const letters = [...LABEL_ALPHABET];
  if (count <= letters.length) {
    return letters.slice(0, count);
  }
  const out: string[] = [];
  for (const a of letters) {
    for (const b of letters) {
      if (out.length === count) {
        return out;
      }
      out.push(a + b);
    }
  }
  return out;
}

/** A row's text with the column and width of every UTF-16 unit (Thai marks share their cell). */
interface RowText {
  text: string;
  col: number[];
  width: number[];
}

function readRow(term: Terminal, y: number, cell: IBufferCell | undefined): RowText {
  const out: RowText = { text: '', col: [], width: [] };
  const line = term.buffer.active.getLine(y);
  if (!line) {
    return out;
  }
  for (let x = 0; x < term.cols; x++) {
    const c = line.getCell(x, cell);
    if (!c) {
      break;
    }
    const w = c.getWidth();
    if (w === 0) {
      continue; // the right half of a wide character
    }
    const chars = c.getChars() || ' ';
    for (let i = 0; i < chars.length; i++) {
      out.text += chars[i];
      out.col.push(x);
      out.width.push(w);
    }
  }
  return out;
}

interface Target {
  label: string;
  text: string;
  /** One decoration per screen row the match covers; the label sits on the first. */
  parts: { marker: IMarker; decoration: IDecoration | undefined }[];
}

export interface QuickSelect {
  /** A keydown while active: true = handled (always, while active). */
  handleKey(ev: KeyboardEvent): void;
  cancel(): void;
  readonly active: boolean;
}

/**
 * Labels what is on screen now. `onPick(text, paste)` gets the chosen text (as typed by the
 * program, Thai display forms undone); `onEnd` runs once, whether something was picked or not.
 * Returns undefined when there is nothing to select.
 */
export function startQuickSelect(
  term: Terminal,
  onPick: (text: string, paste: boolean) => void,
  onEnd: () => void,
): QuickSelect | undefined {
  const buf = term.buffer.active;
  const top = buf.viewportY;
  const cursorLine = buf.baseY + buf.cursorY;
  const cell = buf.getNullCell();

  // Visible rows, soft-wrapped rows joined, so a long URL is one match.
  const found: { text: string; segments: { y: number; x: number; width: number }[] }[] = [];
  let y = top;
  while (y < top + term.rows) {
    const rows: { y: number; row: RowText }[] = [{ y, row: readRow(term, y, cell) }];
    while (y + 1 < top + term.rows && buf.getLine(y + 1)?.isWrapped) {
      y++;
      rows.push({ y, row: readRow(term, y, cell) });
    }
    y++;
    const text = rows.map((r) => r.row.text).join('');
    const at: { y: number; col: number; width: number }[] = [];
    for (const r of rows) {
      r.row.col.forEach((col, i) => at.push({ y: r.y, col, width: r.row.width[i] ?? 1 }));
    }
    for (const m of findQuickMatches(text)) {
      const segments: { y: number; x: number; width: number }[] = [];
      for (let i = m.start; i < m.end; i++) {
        const p = at[i];
        if (!p) {
          continue;
        }
        const seg = segments[segments.length - 1];
        if (seg && seg.y === p.y) {
          seg.width = Math.max(seg.width, p.col + p.width - seg.x);
        } else {
          segments.push({ y: p.y, x: p.col, width: p.width });
        }
      }
      if (segments.length > 0) {
        found.push({ text: m.text, segments });
      }
    }
  }
  if (found.length === 0) {
    return undefined;
  }

  // The newest output (bottom) gets the first labels.
  found.reverse();
  const labels = quickLabels(Math.min(found.length, LABEL_ALPHABET.length ** 2));
  let typed = '';
  let active = true;

  const targets: Target[] = labels.map((label, i) => {
    const f = found[i] as (typeof found)[number];
    const parts: Target['parts'] = [];
    f.segments.forEach((seg, n) => {
      const marker = term.registerMarker(seg.y - cursorLine);
      if (!marker) {
        return;
      }
      const decoration = term.registerDecoration({ marker, x: seg.x, width: seg.width, layer: 'top' });
      decoration?.onRender((el) => {
        el.classList.add('qs-match');
        el.classList.toggle('qs-dim', typed !== '' && !label.startsWith(typed));
        if (n === 0) {
          let tag = el.querySelector<HTMLSpanElement>('.qs-label');
          if (!tag) {
            tag = document.createElement('span');
            tag.className = 'qs-label';
            el.appendChild(tag);
          }
          tag.textContent = label.slice(typed.length > 0 && label.startsWith(typed) ? typed.length : 0);
        }
      });
      parts.push({ marker, decoration });
    });
    return { label, text: f.text, parts };
  });
  if (targets.every((t) => t.parts.length === 0)) {
    // No markers (the alternate screen of a full-screen program): nothing can be labelled.
    return undefined;
  }
  term.refresh(0, term.rows - 1);

  const end = (): void => {
    if (!active) {
      return;
    }
    active = false;
    for (const t of targets) {
      for (const p of t.parts) {
        p.decoration?.dispose();
        p.marker.dispose();
      }
    }
    onEnd();
  };

  return {
    get active() {
      return active;
    },
    cancel: end,
    handleKey(ev) {
      if (!active || ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(ev.key)) {
        return;
      }
      if (ev.key === 'Backspace' && typed !== '') {
        typed = typed.slice(0, -1);
        term.refresh(0, term.rows - 1);
        return;
      }
      // By key position, so it works with the Thai layout too.
      const letter = /^Key([A-Z])$/.exec(ev.code)?.[1]?.toLowerCase();
      if (!letter || ev.ctrlKey || ev.altKey || ev.metaKey) {
        end();
        return;
      }
      const next = typed + letter;
      const hit = targets.find((t) => t.label === next);
      if (hit) {
        end();
        onPick(fromDisplay(hit.text), ev.shiftKey);
        return;
      }
      if (!targets.some((t) => t.label.startsWith(next))) {
        end();
        return;
      }
      typed = next;
      term.refresh(0, term.rows - 1);
    },
  };
}
