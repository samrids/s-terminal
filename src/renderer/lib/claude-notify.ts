import { useConfigStore } from '../store/config-store';
import { useWorkspace } from '../store/workspace-store';

/** The user is looking at this terminal right now (window focused, tab shown). */
export function isWatching(tabId: string): boolean {
  return document.hasFocus() && document.visibilityState === 'visible' && useWorkspace.getState().activeTabId === tabId;
}

/** "project · tab" for toasts (just the tab when they share a name); undefined = no such tab. */
export function terminalLabel(tabId: string): string | undefined {
  const ws = useWorkspace.getState();
  const tab = ws.tabs.find((t) => t.id === tabId);
  if (!tab) {
    return undefined;
  }
  const project = ws.projects.find((p) => p.id === tab.projectId);
  return project && project.name !== tab.title ? `${project.name} · ${tab.title}` : tab.title;
}

/** "<tab id>|<kind>" -> last toast (ms): one toast per tab and kind at most every few seconds. */
const lastToast = new Map<string, number>();
const MIN_GAP_MS = 5000;

/**
 * A Windows toast when Claude needs the user or finished, for terminals the user isn't looking
 * at (Settings → Notifications). Clicking it shows that terminal.
 */
export function notifyClaude(tabId: string, kind: 'waiting' | 'done', detail?: string): void {
  if (!useConfigStore.getState().config.settings.notifications || isWatching(tabId)) {
    return;
  }
  const key = `${tabId}|${kind}`;
  const now = Date.now();
  if (now - (lastToast.get(key) ?? 0) < MIN_GAP_MS) {
    return;
  }
  lastToast.set(key, now);
  const where = terminalLabel(tabId);
  if (where === undefined) {
    return;
  }
  const title = kind === 'waiting' ? `Claude needs you — ${where}` : `Claude finished — ${where}`;
  const body = kind === 'waiting' ? (detail ?? 'Claude is waiting for your input') : 'Click to open the terminal';
  window.nterm.app.notify(tabId, title, body).catch(() => undefined);
}
