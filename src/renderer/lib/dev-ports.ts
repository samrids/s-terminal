/**
 * Dev server links (owner decision 2026-12-12; from cmux): while a command runs in a terminal,
 * local addresses it prints (e.g. Vite's `Local: http://localhost:5173/`) are collected and shown
 * under the terminal's row in the sidebar, where a click opens them in the browser. They are
 * cleared when the command finishes. Only output of a running command counts (shells that report
 * C, i.e. not cmd) and never `claude`'s, whose replies mention addresses that serve nothing.
 */

/** At most this many links per terminal (the first ones printed). */
export const MAX_DEV_URLS = 4;

/** CSI, OSC (BEL or ST terminated), other two-byte escapes. */
// eslint-disable-next-line no-control-regex -- escape sequences are what this removes
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[^[\]]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

const LOCAL_URL = /(?<![\w.])(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})(?![\d.])/gi;
const LISTENING = /\b(?:listening|running|started|serving|available)\b[^\n]{0,40}?\bport\s*:?\s*(\d{2,5})\b/gi;

function portOk(p: number): boolean {
  return p >= 1 && p <= 65535;
}

/**
 * The local addresses in some (ANSI-free) output, as `http(s)://localhost:<port>` in the order
 * printed, without duplicates. 0.0.0.0 and [::] (listen on all) are opened as localhost.
 */
export function findLocalUrls(text: string): string[] {
  const found: { at: number; url: string }[] = [];
  for (const m of text.matchAll(LOCAL_URL)) {
    const port = Number(m[3]);
    if (portOk(port)) {
      const scheme = m[1]?.toLowerCase().startsWith('https') ? 'https' : 'http';
      found.push({ at: m.index, url: `${scheme}://localhost:${port}` });
    }
  }
  for (const m of text.matchAll(LISTENING)) {
    const port = Number(m[1]);
    if (portOk(port)) {
      found.push({ at: m.index, url: `http://localhost:${port}` });
    }
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((f) => f.url))];
}

/** Characters of the previous chunk scanned again, so an address split across chunks is found. */
const CARRY = 256;

export interface DevUrlWatcher {
  /** Raw PTY output of the running command. */
  feed(data: string): void;
  /** The command finished (or the shell exited): forget its links. */
  reset(): void;
}

export function createDevUrlWatcher(onChange: (urls: string[]) => void): DevUrlWatcher {
  let urls: string[] = [];
  let tail = '';
  return {
    feed(data) {
      const text = tail + data;
      tail = text.slice(-CARRY);
      if (urls.length >= MAX_DEV_URLS) {
        return;
      }
      const next = [...urls];
      for (const url of findLocalUrls(stripAnsi(text))) {
        if (!next.includes(url) && next.length < MAX_DEV_URLS) {
          next.push(url);
        }
      }
      if (next.length !== urls.length) {
        urls = next;
        onChange(urls);
      }
    },
    reset() {
      tail = '';
      if (urls.length > 0) {
        urls = [];
        onChange(urls);
      }
    },
  };
}
