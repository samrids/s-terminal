/**
 * A Windows toast when a long command (e.g. a build or a test run) finishes in a terminal the
 * user isn't looking at (owner decision 2026-12-08). Start and end come from the shell
 * integration marks (OSC 633/133 C and D, see command-marks.ts), so cmd, which sends no C, is not
 * covered. `claude` itself is left out: Claude has its own toasts.
 */
import { useConfigStore } from '../store/config-store';
import { isWatching, terminalLabel } from './claude-notify';

/** Shorter commands never get a toast. */
export const COMMAND_NOTIFY_MIN_MS = 15_000;
const MAX_COMMAND_CHARS = 100;

/** The program a command line starts with, lower-case, without path, quotes, `&` or extension. */
export function commandProgram(command: string): string {
  const first = command.trim().replace(/^&\s*/, '').match(/^(?:"([^"]*)"|'([^']*)'|(\S+))/);
  const word = first?.[1] ?? first?.[2] ?? first?.[3] ?? '';
  const name = word.split(/[\\/]/).pop() ?? '';
  return name.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

/** "45 s", "2 min 5 s", "1 h 3 min". */
export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) {
    return `${s} s`;
  }
  const m = Math.floor(s / 60);
  if (m < 60) {
    return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  }
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

/** Title and body of the toast, or undefined when this command gets none. */
export function commandToast(
  command: string,
  exitCode: number | undefined,
  durationMs: number,
): { title: string; body: string } | undefined {
  if (durationMs < COMMAND_NOTIFY_MIN_MS || commandProgram(command) === 'claude') {
    return undefined;
  }
  const line = command.replace(/\s+/g, ' ').trim();
  const shown = line.length > MAX_COMMAND_CHARS ? `${line.slice(0, MAX_COMMAND_CHARS - 1)}…` : line;
  const title =
    exitCode === undefined ? 'Command finished' : exitCode === 0 ? '✓ Command finished' : `✗ Command failed (exit ${exitCode})`;
  return { title, body: `${shown} · ${formatDuration(durationMs)}` };
}

/** Called when a command finishes in a terminal tab. */
export function notifyCommand(tabId: string, command: string, exitCode: number | undefined, durationMs: number): void {
  if (!useConfigStore.getState().config.settings.notifyCommands || isWatching(tabId)) {
    return;
  }
  const toast = commandToast(command, exitCode, durationMs);
  const where = terminalLabel(tabId);
  if (!toast || where === undefined) {
    return;
  }
  window.nterm.app.notify(tabId, `${toast.title} — ${where}`, toast.body).catch(() => undefined);
}
