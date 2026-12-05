import type { IBufferCell, IDisposable, ILink, Terminal } from '@xterm/xterm';
import type { DirEntry } from '../../shared/types';

/** A file mentioned in terminal output, e.g. `src/app.ts:42:7` (line/col are 1-based). */
export interface FileLinkTarget {
  path: string;
  line?: number;
  col?: number;
}

/** One path segment: ASCII word chars, common file name punctuation and Thai (incl. its marks). */
const SEG = String.raw`\.?[\w@+\-\u0E00-\u0E7F][\w.@+\-\u0E00-\u0E7F]*`;

/**
 * Candidate paths with an optional position: `path:12`, `path:12:3`, `path(12,3)`, `path#L12`.
 * Absolute (`C:\...`) or relative; a match never starts inside a longer token (so URLs, which the
 * web-links addon handles, are skipped).
 */
const CANDIDATE = new RegExp(
  String.raw`(?<![\w/\\.:@\-\u0E00-\u0E7F])((?:[A-Za-z]:[\\/]|\.{1,2}[\\/])?(?:${SEG}[\\/])*${SEG})` +
    String.raw`(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s?(\d+))?\)|#L(\d+))?`,
  'g',
);

/** Lines joined across soft wraps are capped so a huge wrapped line stays cheap. */
const MAX_WRAPPED_ROWS = 20;
/** Folder listings are reused this long while the mouse moves over output. */
const LISTING_TTL_MS = 3000;

interface CellPos {
  /** 1-based columns covered by the character (wide chars span two). */
  start: number;
  end: number;
  /** 1-based buffer row. */
  y: number;
}

/** The logical (soft-wrapped) line around `row`, with a buffer position for every UTF-16 unit. */
function logicalLine(term: Terminal, row: number): { text: string; pos: CellPos[] } {
  const buffer = term.buffer.active;
  let first = row;
  while (first > 0 && row - first < MAX_WRAPPED_ROWS && buffer.getLine(first)?.isWrapped) {
    first--;
  }
  let last = row;
  while (last - first < MAX_WRAPPED_ROWS && buffer.getLine(last + 1)?.isWrapped) {
    last++;
  }
  let text = '';
  const pos: CellPos[] = [];
  let cell: IBufferCell | undefined;
  for (let y = first; y <= last; y++) {
    const line = buffer.getLine(y);
    if (!line) {
      break;
    }
    for (let x = 0; x < line.length; x++) {
      cell = line.getCell(x, cell);
      if (!cell) {
        break;
      }
      const width = cell.getWidth();
      if (width === 0) {
        continue; // Right half of a wide character.
      }
      const chars = cell.getChars() || ' ';
      for (let i = 0; i < chars.length; i++) {
        pos.push({ start: x + 1, end: x + width, y: y + 1 });
      }
      text += chars;
    }
  }
  return { text, pos };
}

/** Absolute, normalized Windows path for `p` as seen from `cwd`; undefined if it can't be made. */
export function resolvePath(cwd: string, p: string): string | undefined {
  const absolute = /^[A-Za-z]:[\\/]/.test(p);
  if (!absolute && !/^[A-Za-z]:[\\/]/.test(cwd)) {
    return undefined;
  }
  const parts = (absolute ? p : `${cwd}\\${p}`).split(/[\\/]+/);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      if (out.length > 1) {
        out.pop();
      }
      continue;
    }
    out.push(part);
  }
  return out.length > 1 ? out.join('\\') : undefined;
}

/** Splits a resolved path into its folder and lowercased name. */
function splitPath(path: string): { dir: string; name: string } {
  const i = path.lastIndexOf('\\');
  const dir = path.slice(0, i);
  return { dir: dir.includes('\\') ? dir : `${dir}\\`, name: path.slice(i + 1).toLowerCase() };
}

/** Finds which candidate paths are existing files, listing each folder once (inside projects only). */
class FileChecker {
  private readonly listings = new Map<string, { at: number; files: Promise<Map<string, DirEntry>> }>();

  async find(path: string): Promise<DirEntry | undefined> {
    const { dir, name } = splitPath(path);
    const key = dir.toLowerCase();
    let hit = this.listings.get(key);
    if (!hit || Date.now() - hit.at > LISTING_TTL_MS) {
      // listDir only answers for folders inside a sidebar project; anything else is "no files".
      const files = window.nterm.fs
        .listDir(dir)
        .then((entries) => new Map(entries.filter((e) => e.kind === 'file').map((e) => [e.name.toLowerCase(), e])))
        .catch(() => new Map<string, DirEntry>());
      hit = { at: Date.now(), files };
      this.listings.set(key, hit);
    }
    return (await hit.files).get(name);
  }
}

function toInt(s: string | undefined): number | undefined {
  const n = s === undefined ? NaN : Number.parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Ctrl+click a file path in the output (e.g. Claude Code's `Update(src/app.ts)` or a compiler's
 * `src/app.ts:42:7`) to open it, like VS Code's terminal file links. Only paths to existing files
 * inside a sidebar project become links.
 */
export function registerFileLinks(
  term: Terminal,
  getCwd: () => string,
  onOpen: (target: FileLinkTarget) => void,
): IDisposable {
  const checker = new FileChecker();
  return term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const cwd = getCwd();
      const { text, pos } = logicalLine(term, bufferLineNumber - 1);
      const found: Promise<ILink | undefined>[] = [];
      for (const m of text.matchAll(CANDIDATE)) {
        let raw = m[1];
        const hasPosition = m[2] !== undefined || m[4] !== undefined || m[6] !== undefined;
        if (!hasPosition) {
          raw = raw.replace(/\.+$/, ''); // End of a sentence: "see src/app.ts."
        }
        // Bare words are not paths: need a folder separator or a file extension.
        if (!/[\\/]/.test(raw) && !/\.[^.\\/]+$/.test(raw)) {
          continue;
        }
        const resolved = resolvePath(cwd, raw);
        if (!resolved) {
          continue;
        }
        const startIndex = m.index;
        const endIndex = startIndex + (hasPosition ? m[0].length : raw.length) - 1;
        const from = pos[startIndex];
        const to = pos[endIndex];
        if (!from || !to || to.y < bufferLineNumber || from.y > bufferLineNumber) {
          continue; // Belongs to another row of the wrapped line; that row reports it.
        }
        const target: FileLinkTarget = {
          path: resolved,
          line: toInt(m[2] ?? m[4] ?? m[6]),
          col: toInt(m[3] ?? m[5]),
        };
        found.push(
          checker.find(resolved).then((entry): ILink | undefined =>
            entry
              ? {
                  range: { start: { x: from.start, y: from.y }, end: { x: to.end, y: to.y } },
                  text: text.slice(startIndex, endIndex + 1),
                  decorations: { pointerCursor: true, underline: true },
                  activate(event) {
                    if (event.ctrlKey) {
                      onOpen({ ...target, path: entry.path });
                    }
                  },
                  hover() {
                    if (term.element) {
                      term.element.title = 'Ctrl+click to open the file';
                    }
                  },
                  leave() {
                    term.element?.removeAttribute('title');
                  },
                }
              : undefined,
          ),
        );
      }
      if (found.length === 0) {
        callback(undefined);
        return;
      }
      void Promise.all(found).then((links) => {
        const ok = links.filter((l): l is ILink => l !== undefined);
        callback(ok.length > 0 ? ok : undefined);
      });
    },
  });
}
