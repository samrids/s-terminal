import type { IDisposable, Terminal } from '@xterm/xterm';
import type { SerializeAddon } from '@xterm/addon-serialize';
import { toDisplay } from './thai-display';

/**
 * Terminal output kept across restarts (owner decision 2026-12-05; like VS Code's persistent
 * sessions, which revive a terminal from its serialized buffer). Each project terminal is
 * serialized with @xterm/addon-serialize (text + colors, no modes, no alternate screen) and stored
 * by main (src-tauri/src/scrollback.rs): every minute when it printed something, and when the
 * window closes. When the tab's terminal is created again it is written back before the shell
 * starts, then pushed into the scrollback with ED2 (scrollOnEraseInDisplay), so the new shell
 * starts on an empty screen. (ConPTY's PSEUDOCONSOLE_INHERIT_CURSOR, VS Code's way to start below
 * restored text, put the shell's prompt and the screen out of step in a test on 2026-12-05.)
 */

/** Lines kept per terminal (VS Code: terminal.integrated.persistentSessionScrollback, 100). */
export const KEPT_LINES = 1000;
const SAVE_EVERY_MS = 60_000;
/** How long closing waits for the snapshots (main gives up after 3 s anyway). */
const CLOSE_TIMEOUT_MS = 2_000;

interface Kept {
  serializer: SerializeAddon;
  /** Printed something since the last snapshot. */
  dirty: boolean;
}

/** tab id -> live terminal whose output is kept. */
const live = new Map<string, Kept>();
let enabled = true;
let started = false;

function snapshot(k: Kept): string {
  return k.serializer.serialize({ scrollback: KEPT_LINES, excludeAltBuffer: true, excludeModes: true });
}

async function saveOne(tabId: string, k: Kept): Promise<void> {
  k.dirty = false;
  try {
    await window.nterm.scrollback.save(tabId, snapshot(k));
  } catch {
    // The tab is not saved in the config (yet) or the disk refused: try again next time.
    k.dirty = true;
  }
}

async function saveAll(onlyDirty: boolean): Promise<void> {
  if (!enabled) {
    return;
  }
  const jobs: Promise<void>[] = [];
  for (const [tabId, k] of live) {
    if (!onlyDirty || k.dirty) {
      jobs.push(saveOne(tabId, k));
    }
  }
  await Promise.all(jobs);
}

/** Starts the periodic snapshots and the snapshot on close (once). */
export function startKeepingOutput(): void {
  if (started) {
    return;
  }
  started = true;
  setInterval(() => void saveAll(true), SAVE_EVERY_MS);
  window.nterm.app.onClosing(() => {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS));
    void Promise.race([saveAll(false), timeout]).finally(() => void window.nterm.app.close());
  });
}

/** Settings → "Keep terminal output when s-terminal closes". Turning it off forgets everything. */
export function setKeepOutput(on: boolean): void {
  if (enabled && !on) {
    window.nterm.scrollback.clear();
  }
  enabled = on;
}

/** Keep this terminal's output under `tabId` while it lives. */
export function keepOutput(tabId: string, term: Terminal, serializer: SerializeAddon): IDisposable {
  const k: Kept = { serializer, dirty: false };
  live.set(tabId, k);
  const parsed = term.onWriteParsed(() => {
    k.dirty = true;
  });
  return {
    dispose() {
      parsed.dispose();
      if (live.get(tabId) === k) {
        live.delete(tabId);
      }
    },
  };
}

/** The tab was closed: its output is not needed any more. */
export function forgetOutput(tabId: string): void {
  live.delete(tabId);
  window.nterm.scrollback.delete(tabId);
}

/**
 * Writes the kept output back into a new terminal (before its shell starts), then scrolls it up
 * out of the screen: ConPTY draws the new shell from the top of an empty screen.
 */
export async function restoreOutput(tabId: string, term: Terminal): Promise<void> {
  if (!enabled) {
    return;
  }
  const data = await window.nterm.scrollback.load(tabId).catch(() => null);
  if (!data || data.trim() === '') {
    return;
  }
  await new Promise<void>((resolve) => term.write(toDisplay(data), resolve));
  // The cursor may have been anywhere (e.g. inside Claude Code's input box): put the marker line
  // below the last line that has text.
  const buf = term.buffer.active;
  let last = buf.length - 1;
  while (last >= 0 && (buf.getLine(last)?.translateToString(true).trim() ?? '') === '') {
    last--;
  }
  const row = last - buf.baseY;
  const moveBelow = row >= 0 ? `\x1b[${row + 1};1H\r\n` : '\x1b[H';
  await new Promise<void>((resolve) =>
    term.write(`\x1b[0m${moveBelow}\x1b[90m── Restored from the last session ──\x1b[0m\x1b[2J\x1b[H`, resolve),
  );
}
