import type {
  AppConfig,
  ClaudeDiff,
  ClaudeActivityEvent,
  ClaudeContextEvent,
  ClaudeEditEvent,
  ClaudeSessionInfo,
  DirEntry,
  FileList,
  GitDiff,
  GitResult,
  GitStatus,
  GitSync,
  PtyCreateOptions,
  PtyCreateResult,
  ReadFileResult,
  VersionInfo,
} from './types';

export type Unsubscribe = () => void;

/** The only surface the renderer can use; exposed by the preload script as `window.nterm`. */
export interface NTermApi {
  pty: {
    create(opts: PtyCreateOptions): Promise<PtyCreateResult>;
    write(sessionId: string, data: string): void;
    resize(sessionId: string, cols: number, rows: number): void;
    /** Acknowledge chars written to xterm (flow control, like VS Code). */
    ack(sessionId: string, charCount: number): void;
    kill(sessionId: string): Promise<void>;
    onData(cb: (sessionId: string, data: string) => void): Unsubscribe;
    onExit(cb: (sessionId: string, exitCode: number) => void): Unsubscribe;
  };
  config: {
    load(): Promise<AppConfig>;
    save(config: AppConfig): Promise<void>;
  };
  dialog: {
    pickFolder(): Promise<string | null>;
    /**
     * Native OK/Cancel box; true when OK was pressed. Use this, never window.confirm: the dialog
     * plugin makes that async (a Promise is always truthy) and it cannot show here anyway.
     */
    confirm(message: string, opts?: { title?: string; okLabel?: string; warning?: boolean }): Promise<boolean>;
    /** Native message box with an OK button (instead of window.alert, which shows nothing here). */
    alert(message: string, opts?: { title?: string; warning?: boolean }): Promise<void>;
  };
  app: {
    versions(): Promise<VersionInfo>;
    /** A line in the app's log file (%APPDATA%\s-terminal\logs); short text, never content. */
    log(level: 'info' | 'warn' | 'error', message: string): void;
    /** Open File Explorer on the log file. */
    openLogs(): Promise<void>;
    /** Tell main how many files have unsaved changes (it asks before closing the window). */
    setDirtyCount(count: number): void;
    /** Windows toast + taskbar flash; clicking the toast fires onNotificationClick(tabId). */
    notify(tabId: string, title: string, body: string): Promise<void>;
    onNotificationClick(cb: (tabId: string) => void): Unsubscribe;
    /** Register the system-wide show/hide shortcut ("" = none). Rejects when another app owns it. */
    setHotkey(hotkey: string): Promise<void>;
    /** The window is closing: keep what has to be kept, then call close(). */
    onClosing(cb: () => void): Unsubscribe;
    /** Close the window for real (after onClosing). */
    close(): Promise<void>;
  };
  /** Terminal output kept across restarts, per saved tab (main ignores unsaved tabs). */
  scrollback: {
    save(tabId: string, data: string): Promise<void>;
    load(tabId: string): Promise<string | null>;
    delete(tabId: string): void;
    /** Forget all of it (the setting was turned off). */
    clear(): void;
  };
  project: {
    /** VS Code Peacock color from <root>/.vscode/settings.json (read-only), or null. */
    peacockColor(root: string): Promise<string | null>;
    /** Write "peacock.color" to <root>/.vscode/settings.json (created if missing); null clears it. */
    setPeacockColor(root: string, color: string | null): Promise<void>;
  };
  shell: {
    /** Open File Explorer with the item selected. */
    reveal(path: string): Promise<void>;
  };
  /**
   * Git for a project. `projectDir` must be a project folder in the sidebar; main finds the
   * repository that contains it. File paths are repo-relative.
   */
  git: {
    /** null = the project is not inside a git repository. */
    status(projectDir: string): Promise<GitStatus | null>;
    /** Ahead/behind vs the upstream (cheap; also triggers a background fetch when due). */
    sync(projectDir: string): Promise<GitSync | null>;
    stage(projectDir: string, paths: string[]): Promise<GitResult>;
    stageAll(projectDir: string): Promise<GitResult>;
    unstage(projectDir: string, paths: string[] | 'all'): Promise<GitResult>;
    commit(projectDir: string, message: string): Promise<GitResult>;
    fetch(projectDir: string): Promise<GitResult>;
    pull(projectDir: string): Promise<GitResult>;
    push(projectDir: string): Promise<GitResult>;
    diff(projectDir: string, path: string, staged: boolean): Promise<GitDiff>;
  };
  /** File access, limited by main to the sidebar's project folders. */
  fs: {
    listDir(dir: string): Promise<DirEntry[]>;
    /** Files in a project for Quick Open: what git tracks or would add, or every file outside git. */
    listFiles(root: string): Promise<FileList>;
    readFile(path: string): Promise<ReadFileResult>;
    /** Bytes of an image file (png, jpg, gif, webp, bmp, ico, avif) for the preview tab. */
    readImage(path: string): Promise<ArrayBuffer>;
    /** Returns the new mtime. */
    writeFile(path: string, content: string): Promise<number>;
    /** New empty file or folder called `name` in `dir` (never overwrites). Returns its path. */
    create(dir: string, name: string, folder: boolean): Promise<string>;
    /** Rename a file or folder in its folder (never replaces another item). Returns the new path. */
    rename(path: string, name: string): Promise<string>;
    /** Move a file or folder to the Recycle Bin. */
    delete(path: string): Promise<void>;
    watchDir(dir: string): void;
    unwatchDir(dir: string): void;
    /** Something in a watched folder changed; name is the entry, or null if unknown. */
    onChanged(cb: (dir: string, name: string | null) => void): Unsubscribe;
    /** Absolute paths of files/folders dropped from Windows Explorer (from a drop event). */
    droppedPaths(files: File[]): Promise<string[]>;
  };
  /** Which files Claude Code edits in our terminals (reported by its hook). */
  claude: {
    onEdit(cb: (e: ClaudeEditEvent) => void): Unsubscribe;
    /** How full Claude's context is in a terminal (read from its transcript by main). */
    onContext(cb: (e: ClaudeContextEvent) => void): Unsubscribe;
    /** What Claude is doing right now in a terminal (read from its transcript by main). */
    onActivity(cb: (e: ClaudeActivityEvent) => void): Unsubscribe;
    /** The file before Claude's first edit in that session vs. the file now. */
    diff(sessionId: string, path: string): Promise<ClaudeDiff>;
    /** Drop the kept copies (one file, or all of the session). */
    forget(sessionId: string, path?: string): void;
    /** Past Claude sessions that ran in a project folder (or inside it), newest first. */
    sessions(projectDir: string): Promise<ClaudeSessionInfo[]>;
  };
  /** Clipboard goes through main: navigator.clipboard.readText is blocked in the sandboxed renderer. */
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
}
