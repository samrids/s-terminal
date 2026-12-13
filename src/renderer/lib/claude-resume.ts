import { isClaudeSessionId } from '../../shared/types';
import type { AppSettings } from '../../shared/types';
import { useClaudeEdits } from '../store/claude-edits-store';
import { useWorkspace } from '../store/workspace-store';
import type { Tab } from '../store/workspace-store';

/**
 * Resume Claude after a restart (owner decision 2026-12-06): every hook message carries Claude
 * Code's session id (SessionStart as soon as `claude` starts), saved on the terminal's tab until
 * `claude` exits (SessionEnd). A terminal that still ran Claude when the app closed (its shells
 * are killed without a SessionEnd reaching us) runs `claude --resume <id>` when it starts again.
 */

/** Claude sessions that ended: a late message of one must not mark its tab again. */
const ended = new Set<string>();

let started = false;
export function startClaudeResume(): void {
  if (started) {
    return;
  }
  started = true;
  window.nterm.claude.onEdit((e) => {
    const tabId = useClaudeEdits.getState().sessionTab[e.sessionId];
    if (!tabId) {
      return;
    }
    const ws = useWorkspace.getState();
    if (e.phase === 'end') {
      if (e.claudeSession) {
        ended.add(e.claudeSession);
      }
      ws.setClaudeSession(tabId, undefined);
      return;
    }
    if (e.claudeSession && !ended.has(e.claudeSession)) {
      ws.setClaudeSession(tabId, e.claudeSession);
    }
    // `claude --resume` finds a session by the folder it was started in: reopen the shell there.
    // (The shell reports no folder while claude runs, e.g. after `cd x; claude`.)
    if (e.phase === 'start' && e.cwd) {
      ws.setCwd(tabId, e.cwd);
    }
  });
}

/**
 * What a terminal types when it starts: `claude --resume <id>` if Claude was still running in it
 * when the app closed (and the setting is on) or it was opened to resume a past session, else
 * undefined (its own startup command applies). WSL terminals never get a session (the Windows
 * hook does not run there).
 */
export function resumeCommand(tab: Tab, settings: AppSettings): string | undefined {
  const id = tab.claudeSession;
  if (!(settings.resumeClaude || tab.resumeOnStart) || !id || !isClaudeSessionId(id) || tab.kind === 'file' || tab.shell === 'wsl') {
    return undefined;
  }
  return `claude --resume ${id}`;
}
