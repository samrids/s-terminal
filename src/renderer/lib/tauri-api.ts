// The NTermApi (window.nterm) on top of Tauri: what the Electron preload script used to expose.
// Import this module before anything else that touches window.nterm.

import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { NTermApi, Unsubscribe } from '../../shared/api';
import type { ClaudeActivityEvent, ClaudeContextEvent, ClaudeEditEvent } from '../../shared/types';

type PtyEvent = { kind: 'data'; id: string; data: string } | { kind: 'exit'; id: string; code: number };

const dataListeners = new Set<(id: string, data: string) => void>();
const exitListeners = new Set<(id: string, code: number) => void>();
const fsListeners = new Set<(dir: string, name: string | null) => void>();
const claudeListeners = new Set<(e: ClaudeEditEvent) => void>();
const contextListeners = new Set<(e: ClaudeContextEvent) => void>();
const activityListeners = new Set<(e: ClaudeActivityEvent) => void>();
const notificationListeners = new Set<(tabId: string) => void>();
const closingListeners = new Set<() => void>();

// One ordered channel for all PTY output and exits.
const ptyChannel = new Channel<PtyEvent>();
ptyChannel.onmessage = (e) => {
  if (e.kind === 'data') {
    dataListeners.forEach((cb) => cb(e.id, e.data));
  } else {
    exitListeners.forEach((cb) => cb(e.id, e.code));
  }
};
void invoke('pty_subscribe', { onEvent: ptyChannel });

void listen<[string, string | null]>('fs:changed', (e) => {
  const [dir, name] = e.payload;
  fsListeners.forEach((cb) => cb(dir, name));
});

void listen<ClaudeEditEvent>('claude:edit', (e) => {
  claudeListeners.forEach((cb) => cb(e.payload));
});

void listen<ClaudeContextEvent>('claude:context', (e) => {
  contextListeners.forEach((cb) => cb(e.payload));
});

void listen<ClaudeActivityEvent>('claude:activity', (e) => {
  activityListeners.forEach((cb) => cb(e.payload));
});

void listen<string>('notification:clicked', (e) => {
  notificationListeners.forEach((cb) => cb(e.payload));
});

void listen('app:closing', () => {
  closingListeners.forEach((cb) => cb());
});

/** WebView2's host bridge; only postMessageWithAdditionalObjects is used (see file_drop.rs). */
interface WebView2Bridge {
  postMessageWithAdditionalObjects(message: string, objects: ArrayLike<unknown>): void;
}

function webview2(): WebView2Bridge | undefined {
  const bridge = (window as unknown as { chrome?: { webview?: Partial<WebView2Bridge> } }).chrome?.webview;
  return typeof bridge?.postMessageWithAdditionalObjects === 'function' ? (bridge as WebView2Bridge) : undefined;
}

/** Drop request id -> its pending promise. */
const dropRequests = new Map<string, (paths: string[]) => void>();

void listen<{ id: string; paths: string[] }>('drop:paths', (e) => {
  const resolve = dropRequests.get(e.payload.id);
  if (resolve) {
    dropRequests.delete(e.payload.id);
    resolve(e.payload.paths);
  }
});

/**
 * Hands dropped File objects to main, which reads their paths from WebView2. (Tauri's IPC also
 * sees this message and logs a parse error to the console; harmless.)
 */
function droppedPaths(files: File[]): Promise<string[]> {
  return new Promise((resolve) => {
    const bridge = webview2();
    if (!bridge || files.length === 0) {
      resolve([]);
      return;
    }
    const id = crypto.randomUUID();
    dropRequests.set(id, resolve);
    setTimeout(() => {
      if (dropRequests.delete(id)) {
        resolve([]);
      }
    }, 3000);
    try {
      bridge.postMessageWithAdditionalObjects(`nterm-drop:${id}`, files);
    } catch {
      dropRequests.delete(id);
      resolve([]);
    }
  });
}

const subscribe = <T>(set: Set<T>, cb: T): Unsubscribe => {
  set.add(cb);
  return () => set.delete(cb);
};

/**
 * Keyboard input must reach the shell in order. Each session has at most one pty_write in
 * flight; whatever is typed meanwhile is sent together once it returns.
 */
const writes = new Map<string, { inFlight: boolean; pending: string }>();
function sendWrite(id: string, data: string): void {
  const w = writes.get(id) ?? { inFlight: false, pending: '' };
  writes.set(id, w);
  if (w.inFlight) {
    w.pending += data;
    return;
  }
  w.inFlight = true;
  void invoke('pty_write', { id, data })
    .catch(() => undefined)
    .finally(() => {
      w.inFlight = false;
      const next = w.pending;
      w.pending = '';
      if (next) {
        sendWrite(id, next);
      } else {
        writes.delete(id);
      }
    });
}

const fire = (cmd: string, args: Record<string, unknown>): void => {
  void invoke(cmd, args).catch(() => undefined);
};

const api: NTermApi = {
  pty: {
    create: (opts) => invoke('pty_create', { opts }),
    write: (id, data) => sendWrite(id, data),
    resize: (id, cols, rows) => fire('pty_resize', { id, cols, rows }),
    ack: (id, count) => fire('pty_ack', { id, count }),
    kill: (id) => invoke('pty_kill', { id }),
    onData: (cb) => subscribe(dataListeners, cb),
    onExit: (cb) => subscribe(exitListeners, cb),
  },
  config: {
    load: () => invoke('config_load'),
    save: (config) => invoke('config_save', { config }),
  },
  dialog: {
    pickFolder: () => invoke('dialog_pick_folder'),
    confirm: (message, opts) =>
      invoke<boolean>('dialog_message', {
        message,
        title: opts?.title ?? null,
        okLabel: opts?.okLabel ?? null,
        cancel: true,
        warning: opts?.warning ?? false,
      }),
    alert: async (message, opts) => {
      await invoke<boolean>('dialog_message', {
        message,
        title: opts?.title ?? null,
        okLabel: null,
        cancel: false,
        warning: opts?.warning ?? true,
      });
    },
  },
  app: {
    versions: () => invoke('app_versions'),
    log: (level, message) => fire('app_log', { level, message }),
    openLogs: () => invoke('app_open_logs'),
    setDirtyCount: (count) => fire('app_set_dirty', { count }),
    notify: (tabId, title, body) => invoke('app_notify', { tabId, title, body }),
    onNotificationClick: (cb) => subscribe(notificationListeners, cb),
    setHotkey: (hotkey) => invoke('app_set_hotkey', { hotkey }),
    onClosing: (cb) => subscribe(closingListeners, cb),
    close: () => invoke('app_close'),
  },
  scrollback: {
    save: (tabId, data) => invoke('scrollback_save', { tabId, data }),
    load: (tabId) => invoke('scrollback_load', { tabId }),
    delete: (tabId) => fire('scrollback_delete', { tabId }),
    clear: () => fire('scrollback_clear', {}),
  },
  shell: {
    reveal: (path) => invoke('shell_reveal', { path }),
  },
  git: {
    status: (dir) => invoke('git_status', { dir }),
    sync: (dir) => invoke('git_sync', { dir }),
    stage: (dir, paths) => invoke('git_stage', { dir, paths }),
    stageAll: (dir) => invoke('git_stage_all', { dir }),
    unstage: (dir, paths) => invoke('git_unstage', { dir, paths }),
    commit: (dir, message) => invoke('git_commit', { dir, message }),
    fetch: (dir) => invoke('git_fetch', { dir }),
    pull: (dir) => invoke('git_pull', { dir }),
    push: (dir) => invoke('git_push', { dir }),
    diff: (dir, path, staged) => invoke('git_diff', { dir, path, staged }),
  },
  project: {
    peacockColor: (root) => invoke('project_peacock_color', { root }),
    setPeacockColor: (root, color) => invoke('project_set_peacock_color', { root, color }),
  },
  fs: {
    listDir: (dir) => invoke('fs_list_dir', { dir }),
    listFiles: (root) => invoke('fs_list_files', { root }),
    readFile: (path) => invoke('fs_read_file', { path }),
    readImage: (path) => invoke<ArrayBuffer>('fs_read_image', { path }),
    writeFile: (path, content) => invoke('fs_write_file', { path, content }),
    create: (dir, name, folder) => invoke('fs_create', { dir, name, folder }),
    rename: (path, name) => invoke('fs_rename', { path, name }),
    delete: (path) => invoke('fs_delete', { path }),
    watchDir: (dir) => fire('fs_watch_dir', { dir }),
    unwatchDir: (dir) => fire('fs_unwatch_dir', { dir }),
    onChanged: (cb) => subscribe(fsListeners, cb),
    droppedPaths,
  },
  claude: {
    onEdit: (cb) => subscribe(claudeListeners, cb),
    onContext: (cb) => subscribe(contextListeners, cb),
    onActivity: (cb) => subscribe(activityListeners, cb),
    diff: (sessionId, path) => invoke('claude_edit_diff', { sessionId, path }),
    forget: (sessionId, path) => fire('claude_edit_forget', { sessionId, path: path ?? null }),
    sessions: (projectDir) => invoke('claude_sessions', { projectDir }),
  },
  clipboard: {
    readText: () => invoke('clipboard_read'),
    writeText: (text) => invoke('clipboard_write', { text }),
  },
};

Object.defineProperty(window, 'nterm', { value: api, writable: false, configurable: false });

// Links (e.g. in the About dialog) open in the default browser, never in the app window.
document.addEventListener('click', (e) => {
  const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
  const href = a?.getAttribute('href') ?? '';
  if (/^https?:\/\//i.test(href)) {
    e.preventDefault();
    fire('open_external', { url: href });
  }
});
