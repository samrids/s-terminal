import { commandProgram } from './command-line';

/**
 * Sticky command header (owner decision 2026-12-12; VS Code's terminal sticky scroll): while the
 * top of the view shows a command's output and its prompt has scrolled out above, that command is
 * shown in a one-line header over the terminal's first row; a click scrolls to it.
 */

/**
 * Commands that get no header. VS Code's `terminal.integrated.stickyScroll.ignoredCommands`
 * default: clearing the screen, and AI CLIs, which draw their own UI (a header saying "claude"
 * over a whole Claude session only hides a line).
 */
export const STICKY_IGNORED = new Set(['clear', 'cls', 'clear-host', 'copilot', 'claude', 'codex', 'gemini']);

export interface StickyCandidate {
  /** Buffer line of the prompt. */
  promptLine: number;
  /** Buffer line of the next prompt (where the output ends); undefined while running. */
  endLine: number | undefined;
  command: string | undefined;
}

/**
 * Index of the command to show for a view whose first row is buffer line `top`, or undefined.
 * Only the latest command starting above the view can reach into it (commands are in order and
 * each ends where the next prompt starts).
 */
export function pickStickyCommand(commands: readonly StickyCandidate[], top: number): number | undefined {
  for (let i = commands.length - 1; i >= 0; i--) {
    const c = commands[i];
    if (!c || c.promptLine >= top) {
      continue;
    }
    const reachesView = c.endLine === undefined || c.endLine > top;
    return reachesView && c.command && !STICKY_IGNORED.has(commandProgram(c.command)) ? i : undefined;
  }
  return undefined;
}
