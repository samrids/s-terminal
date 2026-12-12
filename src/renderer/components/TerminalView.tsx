import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppSettings, ShellKind } from '../../shared/types';
import { createXterm } from '../lib/xterm-setup';
import type { ActiveRenderer, XtermHandle } from '../lib/xterm-setup';
import { ackData, attachSession } from '../lib/pty-bus';
import { shortcutKey } from '../lib/keys';
import { terminalScheme } from '../lib/terminal-themes';
import { registerCwdTracking } from '../lib/cwd-tracking';
import { DRAG_PATH, formatPathForShell } from '../lib/path-drop';
import { registerFileLinks } from '../lib/file-links';
import type { FileLinkTarget } from '../lib/file-links';
import { markState, registerCommandMarks } from '../lib/command-marks';
import type { CommandMarks, TermCommand } from '../lib/command-marks';
import { createDevUrlWatcher } from '../lib/dev-ports';
import { startQuickSelect } from '../lib/quick-select';
import type { QuickSelect } from '../lib/quick-select';
import { commandProgram } from '../lib/command-line';
import { fromDisplay, toDisplay } from '../lib/thai-display';
import { registerProgress } from '../lib/osc-progress';
import { keepOutput, restoreOutput } from '../lib/terminal-output';
import type { TermProgress } from '../lib/osc-progress';
import { useClaudeStatus } from '../store/claude-status-store';
import { ContextMenu } from './ContextMenu';
import type { MenuItem } from './ContextMenu';
import { TerminalFind } from './TerminalFind';

export interface TerminalStatus {
  renderer: ActiveRenderer;
  cols: number;
  rows: number;
  useConptyDll: boolean | undefined;
  exited: number | undefined;
}

interface Callbacks {
  onStatus?: (s: TerminalStatus) => void;
  /** OSC 0/2 title from the running program. */
  onTitle?: (title: string) => void;
  /** The shell started; `cwd` is the directory it actually started in. */
  onReady?: (cwd: string, sessionId: string) => void;
  onExit?: (exitCode: number) => void;
  /** The shell reported a new working directory (OSC 9;9 / OSC 7). */
  onCwd?: (cwd: string) => void;
  /** A file path in the output was Ctrl+clicked. */
  onOpenFile?: (target: FileLinkTarget) => void;
  /** OSC 9;4 progress from the running program (undefined = none). */
  onProgress?: (p: TermProgress | undefined) => void;
  /** A command finished (shells that report its start: PowerShell, OSC 133 shells). */
  onCommandFinished?: (command: string, exitCode: number | undefined, durationMs: number) => void;
  /** Local addresses the running command printed (lib/dev-ports.ts); [] when it finished. */
  onDevUrls?: (urls: string[]) => void;
}

interface Props extends Callbacks {
  settings: AppSettings;
  /** Empty/undefined = the user's home directory. */
  cwd?: string;
  shell?: ShellKind;
  /** Tried when `cwd` no longer exists (e.g. the project root), before falling back to home. */
  fallbackCwd?: string;
  /** Typed into the shell once it is ready, e.g. "claude". */
  startupCommand?: string;
  /** Tab id under which this terminal's output is kept across restarts (project terminals). */
  keepId?: string;
  visible: boolean;
  /** Bump to move keyboard focus into this terminal (when visible). */
  focusToken?: number;
  /** A snippet to paste (a new object each time); `run` presses Enter after it. */
  paste?: { text: string; run: boolean };
}

/** Enter waits a moment after a paste, so Claude Code takes it as a keypress, not part of the paste. */
const RUN_AFTER_PASTE_MS = 80;

function killQuietly(id: string): void {
  // The session may already have exited on its own.
  window.nterm.pty.kill(id).catch(() => undefined);
}

/**
 * One xterm + one PTY for the lifetime of the component. Hidden with CSS (never destroyed) when
 * the tab is not active; refit + focus when it becomes visible again. Unmount = dispose + kill.
 */
export function TerminalView(props: Props) {
  const { settings, cwd, shell, fallbackCwd, startupCommand, keepId, visible, focusToken, paste } = props;
  const { onStatus, onTitle, onReady, onExit, onCwd, onOpenFile, onProgress, onCommandFinished, onDevUrls } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<XtermHandle | undefined>(undefined);
  const fitRef = useRef<(() => void) | undefined>(undefined);
  const callbacksRef = useRef<Callbacks>({});
  const settingsRef = useRef(settings);
  // cwd/shell only seed the spawn; later prop changes (e.g. the resolved cwd) must not respawn.
  const spawnRef = useRef({ cwd, shell, fallbackCwd, startupCommand, keepId });
  // Open find widget; `token` is bumped by every Ctrl+F to refocus its input.
  const [find, setFind] = useState<{ handle: XtermHandle; token: number } | undefined>(undefined);
  // A path from the file tree is being dragged over this terminal.
  const [dropping, setDropping] = useState(false);
  // Menu of a command mark (the dot in the left gutter).
  const [cmdMenu, setCmdMenu] = useState<{ x: number; y: number; items: MenuItem[] } | undefined>(undefined);
  // The command shown in the sticky header (its prompt scrolled out above the view).
  const [sticky, setSticky] = useState<TermCommand | undefined>(undefined);
  const marksRef = useRef<CommandMarks | undefined>(undefined);
  // Quick Select (Ctrl+Shift+Space): 'active' while labels show, 'none' briefly when nothing matched.
  const [quickHint, setQuickHint] = useState<'active' | 'none' | undefined>(undefined);

  useEffect(() => {
    callbacksRef.current = { onStatus, onTitle, onReady, onExit, onCwd, onOpenFile, onProgress, onCommandFinished, onDevUrls };
  }, [onStatus, onTitle, onReady, onExit, onCwd, onOpenFile, onProgress, onCommandFinished, onDevUrls]);

  // Created once on mount; settings changes are applied live below.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const handle = createXterm(settingsRef.current);
    handleRef.current = handle;
    const { term } = handle;
    const status: TerminalStatus = {
      renderer: 'dom',
      cols: term.cols,
      rows: term.rows,
      useConptyDll: undefined,
      exited: undefined,
    };
    const emit = (): void => callbacksRef.current.onStatus?.({ ...status, cols: term.cols, rows: term.rows });

    let disposed = false;
    let sessionId: string | undefined;
    // Where relative paths in the output are resolved from: the shell's latest reported folder.
    let cwdNow = '';
    let detach: (() => void) | undefined;

    // The startup command (e.g. "claude") is typed only once the shell shows its first prompt.
    // Typed earlier, PowerShell is still loading the profile / PSReadLine and the text ends up as
    // a ">>" continuation line instead of running.
    let pendingStartup = spawnRef.current.startupCommand;
    let startupFallback: ReturnType<typeof setTimeout> | undefined;
    const sendStartup = (): void => {
      if (startupFallback) {
        clearTimeout(startupFallback);
        startupFallback = undefined;
      }
      if (pendingStartup && sessionId) {
        const cmd = pendingStartup;
        pendingStartup = undefined;
        window.nterm.pty.write(sessionId, `${cmd}\r`);
      }
    };

    handle.onRendererChange((r) => {
      status.renderer = r;
      emit();
    });
    handle.open(container);
    status.renderer = handle.activeRenderer;

    const doFit = (): void => {
      if (container.clientWidth === 0 || container.clientHeight === 0) {
        return;
      }
      try {
        handle.fit.fit();
      } catch {
        // Not laid out yet.
      }
    };
    fitRef.current = doFit;
    doFit();

    // Quick Select: labels on screen while active; the key that ends it is swallowed up to its keyup,
    // so the letter never reaches the shell.
    let quick: QuickSelect | undefined;
    let swallowUntilKeyUp = false;
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    const startQuick = (): void => {
      quick?.cancel();
      if (hintTimer) {
        clearTimeout(hintTimer);
        hintTimer = undefined;
      }
      quick = startQuickSelect(
        term,
        (text, paste) => {
          if (paste) {
            term.paste(text);
          } else {
            void window.nterm.clipboard.writeText(text);
          }
        },
        () => {
          quick = undefined;
          setQuickHint(undefined);
        },
      );
      if (quick) {
        setQuickHint('active');
      } else {
        setQuickHint('none');
        hintTimer = setTimeout(() => setQuickHint(undefined), 1500);
      }
    };
    const cancelQuick = (): void => quick?.cancel();
    container.addEventListener('mousedown', cancelQuick);

    term.onResize(({ cols, rows }) => {
      cancelQuick();
      status.cols = cols;
      status.rows = rows;
      emit();
      if (sessionId) {
        window.nterm.pty.resize(sessionId, cols, rows);
      }
    });

    term.onTitleChange((title) => callbacksRef.current.onTitle?.(fromDisplay(title)));
    registerFileLinks(
      term,
      () => cwdNow,
      (target) => callbacksRef.current.onOpenFile?.(target),
    );
    registerProgress(term, (p) => callbacksRef.current.onProgress?.(p));
    const devUrls = createDevUrlWatcher((urls) => callbacksRef.current.onDevUrls?.(urls));
    const marks = registerCommandMarks(
      term,
      (cmd, x, y) => {
        const copy = (text: string): void => void window.nterm.clipboard.writeText(text);
        const items: MenuItem[] = [];
        if (cmd.command) {
          const command = cmd.command;
          items.push({ label: 'Copy command', onSelect: () => copy(command) });
        }
        const output = marks.output(cmd);
        items.push({
          label: output ? 'Copy output' : 'Copy output (empty)',
          onSelect: () => copy(output),
        });
        setCmdMenu({ x, y, items });
      },
      (cmd, durationMs) => {
        devUrls.reset();
        if (cmd.command) {
          callbacksRef.current.onCommandFinished?.(cmd.command, cmd.exitCode, durationMs);
        }
      },
    );
    marksRef.current = marks;

    // Sticky header: re-checked when the view scrolls or new output is drawn; React state changes
    // only when the command shown changes.
    let shownSticky: TermCommand | undefined;
    let shownState = '';
    const updateSticky = (): void => {
      const next = marks.stickyCommand();
      const state = next ? markState(next) : '';
      if (next !== shownSticky || state !== shownState) {
        shownSticky = next;
        shownState = state;
        // A new object, so the dot follows the command's state (running -> ok / failed).
        setSticky(next ? { ...next } : undefined);
      }
    };
    term.onScroll(updateSticky);
    term.onRender(updateSticky);

    registerCwdTracking(term, (path) => {
      cwdNow = path;
      callbacksRef.current.onCwd?.(path);
      // A new prompt: whatever reported progress has finished.
      callbacksRef.current.onProgress?.(undefined);
      // Our prompt hook reports the cwd while drawing the prompt: the shell is ready for input.
      if (pendingStartup) {
        setTimeout(sendStartup, 50);
      }
    });

    // Paste the clipboard's text (bracketed paste applies). With no text (e.g. only an image),
    // `fallback` is typed instead, so a program that reads the clipboard itself still gets its key.
    const pasteClipboard = (fallback?: string): void => {
      void window.nterm.clipboard.readText().then((text) => {
        if (text) {
          term.paste(text);
        } else if (fallback) {
          term.input(fallback);
        }
      });
    };

    // Right-click: copy the selection, or paste when nothing is selected (Windows Terminal's and
    // VS Code's default on Windows). Programs that track the mouse get the click instead.
    const onContextMenu = (e: MouseEvent): void => {
      e.preventDefault();
      if (term.modes.mouseTrackingMode !== 'none') {
        return;
      }
      if (term.hasSelection()) {
        void window.nterm.clipboard.writeText(fromDisplay(term.getSelection()));
        term.clearSelection();
      } else {
        pasteClipboard();
      }
      term.focus();
    };
    container.addEventListener('contextmenu', onContextMenu);

    // Copy/paste: Ctrl+Shift+C / Ctrl+Shift+V, and Ctrl+V like Windows Terminal and VS Code
    // (PSReadLine 2.4 binds only Shift+Insert to Paste, so a plain ^V did nothing in pwsh). Ctrl+C
    // copies only when there is a selection; otherwise it goes to the PTY as ^C (SIGINT).
    term.attachCustomKeyEventHandler((ev) => {
      if (quick?.active) {
        if (ev.type === 'keydown') {
          quick.handleKey(ev);
          swallowUntilKeyUp = !quick?.active;
        }
        ev.preventDefault();
        return false;
      }
      if (swallowUntilKeyUp) {
        if (ev.type === 'keyup') {
          swallowUntilKeyUp = false;
        }
        ev.preventDefault();
        return false;
      }
      if (ev.type !== 'keydown') {
        return true;
      }
      // Ctrl+Shift+Space: Quick Select (WezTerm's key).
      if (ev.ctrlKey && ev.shiftKey && !ev.altKey && ev.code === 'Space') {
        startQuick();
        ev.preventDefault();
        return false;
      }
      const key = shortcutKey(ev);
      // Ctrl+Up / Ctrl+Down: previous / next command (VS Code). While a command runs (e.g. claude)
      // the keys belong to it.
      if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !marks.isRunning()) {
        if (marks.scrollToCommand(ev.key === 'ArrowUp' ? -1 : 1)) {
          ev.preventDefault();
          return false;
        }
      }
      // Ctrl+F opens find instead of reaching the shell (VS Code default).
      if (ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === 'f') {
        setFind((f) => ({ handle, token: (f?.token ?? 0) + 1 }));
        ev.preventDefault();
        return false;
      }
      if (ev.ctrlKey && !ev.altKey && key === 'c' && (ev.shiftKey || term.hasSelection())) {
        if (term.hasSelection()) {
          void window.nterm.clipboard.writeText(fromDisplay(term.getSelection()));
          term.clearSelection();
        }
        ev.preventDefault();
        return false;
      }
      if (ev.ctrlKey && !ev.altKey && key === 'v') {
        // Ctrl+V with no text in the clipboard still sends ^V (e.g. an app pasting an image).
        pasteClipboard(ev.shiftKey ? undefined : '\x16');
        ev.preventDefault();
        return false;
      }
      return true;
    });

    term.onData((data) => {
      marks.resetNavigation();
      if (sessionId) {
        window.nterm.pty.write(sessionId, data);
        // Typing answers Claude's permission prompt / question.
        useClaudeStatus.getState().input(sessionId, data);
      }
    });
    term.onBinary((data) => {
      if (sessionId) {
        window.nterm.pty.write(sessionId, data);
      }
    });

    const spawn = spawnRef.current;
    const candidates = [spawn.cwd, spawn.fallbackCwd, undefined].filter(
      (c, i, all) => c !== '' && all.indexOf(c) === i,
    );
    // Output kept from the last run is written back (into the scrollback) before the shell starts.
    const kept = spawn.keepId ? keepOutput(spawn.keepId, term, handle.serialize) : undefined;
    const restore = spawn.keepId ? restoreOutput(spawn.keepId, term) : Promise.resolve();
    const create = async (): Promise<Awaited<ReturnType<typeof window.nterm.pty.create>>> => {
      await restore;
      let lastError: unknown;
      for (const c of candidates) {
        try {
          return await window.nterm.pty.create({
            cwd: c,
            shell: spawn.shell,
            cols: Math.max(1, term.cols),
            rows: Math.max(1, term.rows),
          });
        } catch (e) {
          lastError = e;
          if (c) {
            term.write(`[33mFolder not found: ${c}[0m
`);
          }
        }
      }
      throw lastError;
    };
    void create()
      .then((res) => {
        if (disposed) {
          killQuietly(res.sessionId);
          return;
        }
        const id = res.sessionId;
        sessionId = id;
        status.useConptyDll = res.useConptyDll;
        cwdNow = res.cwd;
        handle.onProcessReady(res.windowsPty, res.useConptyDll, (d) => window.nterm.pty.write(id, d));
        callbacksRef.current.onReady?.(res.cwd, id);
        detach = attachSession(
          id,
          (data) => {
            useClaudeStatus.getState().output(id);
            // Dev server links: only from a running command, never from Claude's replies.
            const running = marks.runningCommand();
            if (running?.command && commandProgram(running.command) !== 'claude') {
              devUrls.feed(data);
            }
            term.write(toDisplay(data), () => ackData(id, data.length));
          },
          (code) => {
            sessionId = undefined;
            devUrls.reset();
            status.exited = code;
            emit();
            callbacksRef.current.onProgress?.(undefined);
            term.write(`\r\n\x1b[90m[process exited with code ${code}]\x1b[0m\r\n`);
            callbacksRef.current.onExit?.(code);
          },
        );
        // Sync size in case it changed while spawning.
        window.nterm.pty.resize(id, term.cols, term.rows);
        if (pendingStartup) {
          // Shells without our prompt hook (e.g. WSL) never report a prompt; type it anyway.
          startupFallback = setTimeout(sendStartup, 8000);
        }
        emit();
      })
      .catch((e: unknown) => {
        term.write(`\x1b[31mFailed to start shell: ${String(e)}\x1b[0m\r\n`);
      });

    const ro = new ResizeObserver(() => doFit());
    ro.observe(container);
    emit();

    return () => {
      disposed = true;
      if (startupFallback) {
        clearTimeout(startupFallback);
      }
      ro.disconnect();
      container.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('mousedown', cancelQuick);
      cancelQuick();
      if (hintTimer) {
        clearTimeout(hintTimer);
      }
      marks.dispose();
      marksRef.current = undefined;
      kept?.dispose();
      detach?.();
      if (sessionId) {
        killQuietly(sessionId);
      }
      fitRef.current = undefined;
      handleRef.current = undefined;
      handle.dispose();
    };
  }, []);

  useEffect(() => {
    settingsRef.current = settings;
    handleRef.current?.updateSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (visible) {
      fitRef.current?.();
      handleRef.current?.term.focus();
    }
  }, [visible, focusToken]);

  // Snippets (Quick Open, `>`): pasted like Ctrl+Shift+V, so bracketed paste applies (Claude Code
  // takes several lines as one paste instead of sending the first one).
  useEffect(() => {
    const term = handleRef.current?.term;
    if (!paste || !term) {
      return;
    }
    term.paste(paste.text);
    term.focus();
    if (!paste.run) {
      return;
    }
    const t = setTimeout(() => term.input('\r'), RUN_AFTER_PASTE_MS);
    return () => clearTimeout(t);
  }, [paste]);

  const closeFind = useCallback(() => {
    setFind(undefined);
    handleRef.current?.term.focus();
  }, []);

  return (
    <div
      className={`terminal-pane${dropping ? ' drop-target' : ''}`}
      // The gutter and the space fit() leaves take the scheme's background too.
      style={{ display: visible ? 'block' : 'none', background: terminalScheme(settings.terminalTheme).theme.background }}
      onDragOver={(e) => {
        // A path from the file tree, or files from Windows Explorer.
        if (e.dataTransfer.types.includes(DRAG_PATH) || e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setDropping(true);
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) {
          setDropping(false);
        }
      }}
      onDrop={(e) => {
        setDropping(false);
        const term = handleRef.current?.term;
        if (!term) {
          return;
        }
        const kind = shell ?? settings.defaultShell;
        // Typed, not run (like VS Code). Pasted so Claude Code sees it as one paste.
        const type = (paths: string[]): void => {
          if (paths.length > 0) {
            term.paste(paths.map((p) => formatPathForShell(p, kind)).join(' '));
          }
          term.focus();
        };
        const path = e.dataTransfer.getData(DRAG_PATH);
        if (path) {
          e.preventDefault();
          type([path]);
          return;
        }
        // From Explorer: the files must be taken now; their paths come back from main.
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) {
          e.preventDefault();
          void window.nterm.fs.droppedPaths(files).then(type);
        }
      }}
    >
      <div ref={containerRef} className="terminal-view" />
      {sticky?.command && (
        <div
          className="terminal-sticky"
          style={{
            fontFamily: settings.fontFamily,
            fontSize: settings.fontSize,
            height: Math.round(settings.fontSize * settings.lineHeight),
            lineHeight: `${Math.round(settings.fontSize * settings.lineHeight)}px`,
            background: terminalScheme(settings.terminalTheme).theme.background,
            color: terminalScheme(settings.terminalTheme).theme.foreground,
          }}
          title={`${sticky.command}\nClick to scroll to this command`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            marksRef.current?.revealCommand(sticky);
            handleRef.current?.term.focus();
          }}
          onWheel={(e) => {
            // The header sits over the first row: wheel events still scroll the terminal.
            handleRef.current?.term.scrollLines(Math.sign(e.deltaY) * 3);
          }}
        >
          <span className={`terminal-sticky-dot ${markState(sticky)}`} />
          <span className="terminal-sticky-text">{sticky.command}</span>
        </div>
      )}
      {quickHint && (
        <div className="quick-select-hint">
          {quickHint === 'active' ? (
            <>
              Type a label to <b>copy</b> · Shift+label to <b>paste</b> · Esc to cancel
            </>
          ) : (
            'Nothing to select on screen'
          )}
        </div>
      )}
      {cmdMenu && (
        <ContextMenu
          x={cmdMenu.x}
          y={cmdMenu.y}
          items={cmdMenu.items}
          onClose={() => {
            setCmdMenu(undefined);
            handleRef.current?.term.focus();
          }}
        />
      )}
      {find && (
        <TerminalFind term={find.handle.term} search={find.handle.search} focusToken={find.token} onClose={closeFind} />
      )}
    </div>
  );
}
