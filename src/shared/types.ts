// Types shared by the main, preload and renderer processes.

export type ShellKind = 'pwsh' | 'powershell' | 'cmd' | 'wsl';
export type RendererKind = 'auto' | 'webgl' | 'dom';

/** Terminal color schemes (same list as src-tauri/src/config.rs; colors in renderer/lib/terminal-themes.ts). */
export const TERMINAL_THEMES = ['dark-modern', 'dark-plus', 'campbell', 'one-half-dark', 'solarized-dark', 'dracula', 'tokyo-night'] as const;
export type TerminalThemeId = (typeof TERMINAL_THEMES)[number];

export interface Project {
  id: string;
  name: string;
  path: string;
  color?: string;
  collapsed: boolean;
  /** Whether the file tree is shown under the project in the sidebar. */
  filesOpen?: boolean;
  /** Whether the Source Control (git) section is shown under the project. */
  gitOpen?: boolean;
  /** Sidebar group the project is in; missing = not in a group. */
  groupId?: string;
  /** Snippets offered only in this project's terminals (Ctrl+P, then `>`). */
  snippets?: Snippet[];
  order: number;
}

/**
 * Text to paste into a terminal from Quick Open (Ctrl+P, then `>`; owner decision 2026-12-08).
 * Pasted, not run, unless `run` is set (then Enter follows). Limits: see SNIPPET_LIMITS.
 */
export interface Snippet {
  id: string;
  name: string;
  text: string;
  run?: boolean;
}

/** Same limits as src-tauri/src/config.rs (sanitize_snippets). */
export const SNIPPET_LIMITS = { count: 200, name: 100, text: 4000 } as const;

/** A named, colored group of projects in the sidebar (only a sidebar folder: nothing on disk). */
export interface ProjectGroup {
  id: string;
  name: string;
  color?: string;
  collapsed: boolean;
  order: number;
}

/** 'diff' tabs are never saved. */
export type TabKind = 'terminal' | 'file' | 'diff';

export interface TabState {
  id: string;
  /** Missing = 'terminal' (configs written before file tabs existed). */
  kind?: TabKind;
  /** Absolute path of the open file (file tabs only). */
  filePath?: string;
  projectId: string | null;
  title: string;
  /** True when the user renamed the tab (title is then not updated automatically). */
  renamed?: boolean;
  /** Last known working directory (tracked via OSC 9;9 / OSC 7); restored on restart. */
  cwd: string;
  shell: ShellKind;
  color?: string;
  pinned: boolean;
  startupCommand?: string;
  /**
   * Claude Code session running in this terminal (from the hook), kept until `claude` exits. A
   * terminal that still ran Claude when the app closed runs `claude --resume <id>` on restart.
   */
  claudeSession?: string;
  order: number;
}

export interface AppSettings {
  defaultShell: ShellKind;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  renderer: RendererKind;
  /** Terminal color scheme (colors only; Thai cell widths are not affected). */
  terminalTheme: TerminalThemeId;
  /**
   * Use the bundled conpty.dll (from Windows Terminal, as shipped with node-pty) instead of the one in Windows.
   * Mirrors VS Code's `terminal.integrated.windowsUseConptyDll` (default true).
   */
  useConptyDll: boolean;
  /** Sidebar width in px (dragged by the user). */
  sidebarWidth: number;
  /** Windows notifications when Claude needs you or finishes, in a terminal you aren't looking at. */
  notifications: boolean;
  /** Windows notifications when a command of 15 s or more finishes in a terminal you aren't looking at. */
  notifyCommands: boolean;
  /** System-wide shortcut that shows/hides the window; one of GLOBAL_HOTKEYS ("" = off). */
  globalHotkey: string;
  /** Project terminals show their last output again after a restart (stored in %APPDATA%). */
  restoreOutput: boolean;
  /** Terminals that still ran Claude Code when the app closed run `claude --resume <id>` on restart. */
  resumeClaude: boolean;
}

/** The show/hide shortcuts Settings offers (same list as src-tauri/src/hotkey.rs). */
export const GLOBAL_HOTKEYS = ['', 'Ctrl+Alt+T', 'Ctrl+Alt+Space', 'Win+Alt+T', 'Win+`'] as const;

/** Font size limits (Settings, Ctrl+= / Ctrl+-; main clamps the same range). */
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;

export const SIDEBAR_MIN_WIDTH = 160;
export const SIDEBAR_MAX_WIDTH = 640;
export const SIDEBAR_DEFAULT_WIDTH = 240;

/** v2 (2026-12-04): added project groups. v3 (2026-12-08): added snippets. */
export const CONFIG_VERSION = 3;

export interface AppConfig {
  version: typeof CONFIG_VERSION;
  groups: ProjectGroup[];
  projects: Project[];
  /** Terminals of projects (always) and pinned ungrouped tabs (Phase 3). */
  tabs: TabState[];
  /** Snippets offered in every terminal (a project's own come first). */
  snippets: Snippet[];
  /** Tab that was active when the app was closed. */
  activeTabId?: string;
  settings: AppSettings;
}

/** Mirrors VS Code's IProcessReadyWindowsPty. */
export interface WindowsPtyInfo {
  backend: 'conpty';
  buildNumber: number;
}

export interface PtyCreateOptions {
  cwd?: string;
  shell?: ShellKind;
  cols: number;
  rows: number;
}

export interface PtyCreateResult {
  sessionId: string;
  /** The directory the shell was actually started in. */
  cwd: string;
  windowsPty: WindowsPtyInfo | undefined;
  /** Whether the bundled conpty.dll is in use (VS Code enables reflowCursorLine for it). */
  useConptyDll: boolean;
}

export interface VersionInfo {
  /** s-terminal's own version. */
  app: string;
  tauri: string;
  webview2: string;
  windowsBuild: number;
}

// VS Code: DEFAULT_LINE_HEIGHT = isLinux ? 1.1 : 1, editor font on Windows = Consolas, 'Courier New', monospace.
export const DEFAULT_SETTINGS: AppSettings = {
  defaultShell: 'pwsh',
  // Not VS Code's values: Consolas cells are narrower than Thai glyphs, which get squeezed by
  // rescaleOverlappingGlyphs. Owner decision 2026-12-04, see docs/thai-test-results.md.
  // Consolas before Leelawadee UI: without Cascadia Mono (Windows Server) the cells come from a
  // monospace font; Thai still comes from Leelawadee UI (keep in sync with config.rs).
  fontFamily: "'Cascadia Mono', Consolas, 'Leelawadee UI', monospace",
  fontSize: 16,
  lineHeight: 1.2,
  renderer: 'auto',
  terminalTheme: 'dark-modern',
  useConptyDll: true,
  sidebarWidth: 240,
  notifications: true,
  notifyCommands: true,
  globalHotkey: 'Ctrl+Alt+T',
  restoreOutput: true,
  resumeClaude: true,
};

export const DEFAULT_CONFIG: AppConfig = {
  version: CONFIG_VERSION,
  groups: [],
  projects: [],
  tabs: [],
  snippets: [],
  settings: DEFAULT_SETTINGS,
};

/** VS Code FlowControlConstants. */
export const FlowControl = {
  HighWatermarkChars: 100000,
  LowWatermarkChars: 5000,
  CharCountAckSize: 5000,
} as const;

export const IpcChannel = {
  PtyCreate: 'pty:create',
  PtyWrite: 'pty:write',
  PtyResize: 'pty:resize',
  PtyKill: 'pty:kill',
  PtyAck: 'pty:ack',
  PtyData: 'pty:data',
  PtyExit: 'pty:exit',
  ConfigLoad: 'config:load',
  ConfigSave: 'config:save',
  DialogPickFolder: 'dialog:pickFolder',
  AppVersions: 'app:versions',
  FsListDir: 'fs:listDir',
  FsReadFile: 'fs:readFile',
  FsWriteFile: 'fs:writeFile',
  FsWatchDir: 'fs:watchDir',
  FsUnwatchDir: 'fs:unwatchDir',
  FsChanged: 'fs:changed',
  PeacockColor: 'project:peacockColor',
  PeacockWrite: 'project:setPeacockColor',
  ShellReveal: 'shell:reveal',
  GitStatus: 'git:status',
  GitSync: 'git:sync',
  GitStage: 'git:stage',
  GitStageAll: 'git:stageAll',
  GitUnstage: 'git:unstage',
  GitCommit: 'git:commit',
  GitFetch: 'git:fetch',
  GitPull: 'git:pull',
  GitPush: 'git:push',
  GitDiff: 'git:diff',
  AppSetDirty: 'app:setDirty',
  ClipboardRead: 'clipboard:readText',
  ClipboardWrite: 'clipboard:writeText',
} as const;

export interface DirEntry {
  name: string;
  path: string;
  kind: 'file' | 'dir';
}

/** Files of a project for Quick Open (fs_list_files): relative paths, Windows separators. */
export interface FileList {
  files: string[];
  /** The project has more files than the limit (20,000); the rest are left out. */
  truncated: boolean;
}

export type ReadFileResult =
  | { kind: 'text'; content: string; mtimeMs: number }
  | { kind: 'binary'; size: number }
  | { kind: 'tooLarge'; size: number };

/** Files larger than this are not opened in the editor. */
export const MAX_EDIT_BYTES = 5 * 1024 * 1024;

export interface GitFileChange {
  /** Repo-relative, forward slashes (as git prints it). */
  path: string;
  /** For renames: the old path. */
  origPath?: string;
  /** Index (staged) status letter, '.' = unchanged. */
  index: string;
  /** Working-tree status letter, '.' = unchanged, '?' = untracked. */
  worktree: string;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitStatus {
  /** Absolute repository root. */
  root: string;
  /** null = detached HEAD. */
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileChange[];
}

/** Local branch vs its remote, for the sidebar badge (no working-tree scan). */
export interface GitSync {
  /** null = detached HEAD. */
  branch: string | null;
  /** e.g. "origin/main"; null = the branch has not been published. */
  upstream: string | null;
  /** Commits to push. */
  ahead: number;
  /** Commits to pull (as of the last fetch; fetched in the background every few minutes). */
  behind: number;
  /** The repository has at least one remote. */
  hasRemote: boolean;
}

export interface GitResult {
  ok: boolean;
  /** git's output (shown to the user on failure). */
  output: string;
}

/** From the Claude Code hook (src-tauri/src/claude_hook.rs), event "claude:edit". */
export interface ClaudeEditEvent {
  /** PTY session of the terminal Claude runs in. */
  sessionId: string;
  /**
   * pre = about to edit (or waiting for permission), post = edited (Edit/Write, or a file that
   * changed while Claude was working), stop = Claude finished its turn, prompt = the user sent a
   * new prompt (a new turn starts), attention = Claude waits for the user (permission prompt or a
   * question), start = `claude` started (or resumed / cleared: a new session id), end = `claude` exited.
   */
  phase: 'pre' | 'post' | 'stop' | 'prompt' | 'attention' | 'start' | 'end';
  tool: string | null;
  /** Absolute path (null for stop / prompt / attention / end). */
  path: string | null;
  /** attention: the tool asking for permission (PermissionRequest) or the notification type. */
  detail: string | null;
  /** attention: Claude's own message, when it sent one. */
  text: string | null;
  /** Claude Code's own session id (a plain id: letters, digits, '-', '_'). */
  claudeSession: string | null;
  /** start: the folder `claude` runs in (exists), where it can be resumed. */
  cwd: string | null;
}

/** A past Claude Code session of a project (src-tauri/src/claude_sessions.rs): metadata only. */
export interface ClaudeSessionInfo {
  /** Claude Code's session id (a plain id, checked by main). */
  id: string;
  /** The `/rename` name, else Claude's own title; null if it has none yet. */
  title: string | null;
  /** The folder `claude` started in: `claude --resume` finds the session from there. */
  cwd: string;
  cwdExists: boolean;
  branch: string | null;
  /** Last change, ms since the Unix epoch. */
  modified: number;
  /** Where it ran: "cli", "claude-vscode", "claude-desktop", ... */
  entrypoint: string | null;
}

/** Claude Code session ids are typed into a shell (`claude --resume <id>`): plain ids only. */
export function isClaudeSessionId(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

/** How full Claude's context is in a terminal (src-tauri/src/claude_context.rs), event "claude:context". */
export interface ClaudeContextEvent {
  /** PTY session of the terminal Claude runs in. */
  sessionId: string;
  /** Prompt size of Claude's newest request, in tokens; null = unknown (compacted, or `claude` exited). */
  tokens: number | null;
  /** The model's context window, in tokens. */
  window: number | null;
  model: string | null;
}

/** What Claude is doing right now (src-tauri/src/claude_activity.rs), event "claude:activity". Sent only while a turn runs. */
export interface ClaudeActivityEvent {
  /** PTY session of the terminal Claude runs in. */
  sessionId: string;
  /** The running tool; null = Claude is thinking / writing. */
  tool: string | null;
  /** e.g. the file name, or Claude's description of a shell command (never the command). */
  subject: string | null;
  /** Other tools running at the same time. */
  more: number;
}

export type GitDiff = { kind: 'text'; original: string; modified: string } | { kind: 'binary' } | { kind: 'tooLarge' };

/**
 * What Claude changed in a file. base: "snapshot" = copy kept before Claude's first Edit/Write,
 * "git" = last commit (the file changed another way, e.g. through Bash), "none" = no earlier version.
 */
export type ClaudeDiff = GitDiff & { base: 'snapshot' | 'git' | 'none' };
