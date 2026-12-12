import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm';
import { fromDisplay } from './thai-display';
import { pickStickyCommand } from './sticky-command';

/**
 * Command marks (owner decision 2026-12-05; from VS Code's shell integration decorations).
 *
 * Our prompt hook (src-tauri/src/shell.rs) reports VS Code's OSC 633 sequences; OSC 133
 * (FinalTerm, e.g. a WSL shell with its own integration) is read the same way:
 *   A = prompt starts, B = input starts, E;<command line> (633 only), C = command runs,
 *   D[;exit code] = command finished.
 * Each command gets a dot in the left gutter (running / succeeded / failed; click for a menu)
 * and the same color in the overview ruler beside the scrollbar (VS Code), Ctrl+Up / Ctrl+Down
 * scroll to the previous / next command, and the command whose output fills the top of the view
 * is shown in a sticky header (VS Code's terminal sticky scroll, see sticky-command.ts).
 */

export interface TermCommand {
  /** First line of the prompt. */
  prompt: IMarker;
  /** Where the user's input starts. */
  input?: { marker: IMarker; x: number };
  /** The line where the command's output starts. */
  exec?: IMarker;
  /** The next prompt's line (the output ends just before it). */
  end?: IMarker;
  /** Undefined while running or when the shell can't tell (cmd). */
  exitCode?: number;
  /** The command line (633;E, else read from the screen). */
  command?: string;
  /** When it started running (C; Date.now()). Undefined for shells that send no C (cmd). */
  startedAt?: number;
  decoration?: IDecoration;
}

export interface CommandMarks extends IDisposable {
  /** Selects the previous / next command (Ctrl+Up / Ctrl+Down). False = no commands (let the key through). */
  scrollToCommand(direction: -1 | 1): boolean;
  /** The user typed: the next Ctrl+Up starts from the latest command again. */
  resetNavigation(): void;
  /** A command is running right now (keys belong to it). */
  isRunning(): boolean;
  output(cmd: TermCommand): string;
  /** The running command (C seen, no D yet), if any. */
  runningCommand(): TermCommand | undefined;
  /** The command to show in the sticky header for the current scroll position. */
  stickyCommand(): TermCommand | undefined;
  /** Scrolls to a command and highlights it (a click on the sticky header). */
  revealCommand(cmd: TermCommand): void;
}

/** Overview ruler colors, the same as the gutter dots (styles.css `.cmd-mark`). */
const RULER_COLORS = { running: '#8b8b8b', neutral: '#5a8fd6', ok: '#5a8fd6', failed: '#f14c4c' } as const;

export function markState(cmd: Pick<TermCommand, 'end' | 'exitCode'>): keyof typeof RULER_COLORS {
  return cmd.end === undefined ? 'running' : cmd.exitCode === undefined ? 'neutral' : cmd.exitCode === 0 ? 'ok' : 'failed';
}

/** VS Code's escaping of 633 values: `\\` = backslash, `\xNN` = any other character. */
export function unescapeValue(v: string): string {
  return v.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_m, what: string, hex: string | undefined) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : what,
  );
}

/** Splits an OSC 633/133 body into its letter and arguments. */
export function parseMark(data: string): { kind: string; args: string[] } | undefined {
  const [kind, ...args] = data.split(';');
  return kind && /^[A-Z]$/.test(kind) ? { kind, args } : undefined;
}

/** Text of buffer lines [from, to), soft-wrapped lines joined. */
function readLines(term: Terminal, from: number, to: number, firstX = 0): string {
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let y = from; y < to; y++) {
    const line = buf.getLine(y);
    if (!line) {
      break;
    }
    const text = fromDisplay(line.translateToString(true, y === from ? firstX : 0));
    if (line.isWrapped && out.length > 0) {
      out[out.length - 1] += text;
    } else {
      out.push(text);
    }
  }
  while (out.length > 0 && out[out.length - 1]?.trim() === '') {
    out.pop();
  }
  return out.join('\n');
}

export function registerCommandMarks(
  term: Terminal,
  onMenu: (cmd: TermCommand, x: number, y: number) => void,
  /** A command that was seen starting (C) has finished (D). */
  onFinished?: (cmd: TermCommand, durationMs: number) => void,
): CommandMarks {
  const commands: TermCommand[] = [];
  let current: TermCommand | undefined;
  const disposables: IDisposable[] = [];

  const lineOf = (m: IMarker | undefined): number => (m && !m.isDisposed ? m.line : -1);

  const decorate = (cmd: TermCommand): void => {
    if (cmd.decoration || cmd.prompt.isDisposed) {
      return;
    }
    const decoration = term.registerDecoration({
      marker: cmd.prompt,
      width: 1,
      layer: 'top',
      overviewRulerOptions: { color: RULER_COLORS[markState(cmd)], position: 'left' },
    });
    if (!decoration) {
      return;
    }
    cmd.decoration = decoration;
    decoration.onRender((el) => {
      const state = markState(cmd);
      el.className = `xterm-decoration cmd-mark ${state}`;
      el.title =
        state === 'running'
          ? `Running: ${cmd.command ?? ''}`
          : state === 'failed'
            ? `Failed: ${cmd.command ?? ''}\nClick for actions`
            : `${cmd.command ?? 'Command'}\nClick for actions`;
      el.onmousedown = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };
      el.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onMenu(cmd, e.clientX, e.clientY);
      };
    });
  };

  /** The command text as typed (used when the shell sent no 633;E, e.g. cmd). */
  const readCommand = (cmd: TermCommand, until: number): string | undefined => {
    if (!cmd.input || cmd.input.marker.isDisposed) {
      return undefined;
    }
    const from = cmd.input.marker.line;
    const text = readLines(term, from, Math.max(from + 1, until), cmd.input.x).trim();
    return text || undefined;
  };

  const finish = (cmd: TermCommand, exitCode: number | undefined): void => {
    cmd.end = term.registerMarker(0);
    cmd.exitCode = exitCode;
    if (cmd.command === undefined && !cmd.exec) {
      // No C (cmd): the command line is what was typed after the prompt.
      const inputLine = lineOf(cmd.input?.marker);
      cmd.command = readCommand(cmd, inputLine >= 0 ? inputLine + 1 : 0);
    }
    if (cmd.command) {
      decorate(cmd);
      if (cmd.decoration) {
        cmd.decoration.options.overviewRulerOptions = { color: RULER_COLORS[markState(cmd)], position: 'left' };
      }
      // onRender runs again on the next refresh, with the final state.
      term.refresh(0, term.rows - 1);
    } else {
      // Empty line / Ctrl+C at the prompt: nothing ran, no mark.
      const i = commands.indexOf(cmd);
      if (i >= 0) {
        commands.splice(i, 1);
      }
      cmd.decoration?.dispose();
    }
  };

  const handle = (data: string): boolean => {
    const mark = parseMark(data);
    if (!mark) {
      return false;
    }
    switch (mark.kind) {
      case 'A': {
        if (current && !current.end) {
          // A new prompt without D (cmd): the previous command ended here.
          finish(current, undefined);
        }
        const prompt = term.registerMarker(0);
        if (!prompt) {
          return true;
        }
        const cmd: TermCommand = { prompt };
        prompt.onDispose(() => {
          cmd.decoration?.dispose();
          const i = commands.indexOf(cmd);
          if (i >= 0) {
            commands.splice(i, 1);
          }
        });
        commands.push(cmd);
        current = cmd;
        navIndex = undefined;
        return true;
      }
      case 'B': {
        const marker = current ? term.registerMarker(0) : undefined;
        if (current && marker) {
          current.input = { marker, x: term.buffer.active.cursorX };
        }
        return true;
      }
      case 'E':
        if (current) {
          current.command = fromDisplay(unescapeValue(mark.args[0] ?? '').trim()) || undefined;
        }
        return true;
      case 'C':
        if (current) {
          current.exec = term.registerMarker(0);
          current.startedAt = Date.now();
          current.command ??= readCommand(current, lineOf(current.exec));
          if (current.command) {
            decorate(current);
          }
        }
        return true;
      case 'D':
        if (current && !current.end) {
          const code = mark.args[0] !== undefined && mark.args[0] !== '' ? Number(mark.args[0]) : undefined;
          const cmd = current;
          finish(cmd, code !== undefined && Number.isFinite(code) ? code : undefined);
          if (cmd.startedAt !== undefined && cmd.command) {
            onFinished?.(cmd, Date.now() - cmd.startedAt);
          }
        }
        return true;
      default:
        return true; // P (properties) and others: understood, nothing to do.
    }
  };

  disposables.push(term.parser.registerOscHandler(633, handle), term.parser.registerOscHandler(133, handle));

  /**
   * Ctrl+Up / Ctrl+Down step through the commands like VS Code: the first Ctrl+Up selects the
   * latest command, each further press the one before it. Undefined = not navigating (bottom).
   * Typing or a new prompt ends navigation.
   */
  let navIndex: number | undefined;
  let highlight: { decoration: IDecoration | undefined; timer: ReturnType<typeof setTimeout> } | undefined;

  const clearHighlight = (): void => {
    if (highlight) {
      clearTimeout(highlight.timer);
      highlight.decoration?.dispose();
      highlight = undefined;
    }
  };

  /** Highlights a whole command (prompt, input and output) for a moment. */
  const flash = (cmd: TermCommand): void => {
    clearHighlight();
    const buf = term.buffer.active;
    const start = cmd.prompt.line;
    const end = lineOf(cmd.end) >= 0 ? lineOf(cmd.end) : buf.baseY + buf.cursorY + 1;
    const height = Math.max(1, Math.min(term.rows, end - start));
    const decoration = term.registerDecoration({ marker: cmd.prompt, width: term.cols, height, layer: 'top' });
    decoration?.onRender((el) => el.classList.add('cmd-flash'));
    highlight = { decoration, timer: setTimeout(clearHighlight, 1200) };
  };

  /** Scrolls only when the line is not on screen. */
  const reveal = (line: number): void => {
    const top = term.buffer.active.viewportY;
    if (line < top || line >= top + term.rows) {
      term.scrollToLine(line);
    }
  };

  const resetNavigation = (): void => {
    navIndex = undefined;
    clearHighlight();
  };

  return {
    scrollToCommand(direction) {
      if (term.buffer.active.type !== 'normal') {
        return false;
      }
      const list = commands.filter((c) => c.decoration && !c.prompt.isDisposed);
      if (list.length === 0) {
        navIndex = undefined;
        return false;
      }
      if (navIndex !== undefined && navIndex >= list.length) {
        // Old commands left the scrollback since the last step.
        navIndex = list.length - 1;
      }
      if (direction < 0) {
        navIndex = navIndex === undefined ? list.length - 1 : Math.max(0, navIndex - 1);
      } else if (navIndex === undefined || navIndex + 1 >= list.length) {
        // Past the latest command: back to the prompt.
        resetNavigation();
        term.scrollToBottom();
        return true;
      } else {
        navIndex += 1;
      }
      const target = list[navIndex];
      if (target) {
        reveal(target.prompt.line);
        flash(target);
      }
      return true;
    },
    resetNavigation,
    isRunning() {
      return current !== undefined && current.exec !== undefined && current.end === undefined;
    },
    runningCommand() {
      return current !== undefined && current.exec !== undefined && current.end === undefined ? current : undefined;
    },
    stickyCommand() {
      const buf = term.buffer.active;
      if (buf.type !== 'normal') {
        return undefined;
      }
      const list = commands.filter((c) => c.decoration && !c.prompt.isDisposed);
      const i = pickStickyCommand(
        list.map((c) => ({ promptLine: c.prompt.line, endLine: lineOf(c.end) >= 0 ? lineOf(c.end) : undefined, command: c.command })),
        buf.viewportY,
      );
      return i === undefined ? undefined : list[i];
    },
    revealCommand(cmd) {
      if (cmd.prompt.isDisposed) {
        return;
      }
      term.scrollToLine(cmd.prompt.line);
      flash(cmd);
    },
    output(cmd) {
      const start = lineOf(cmd.exec) >= 0 ? lineOf(cmd.exec) : lineOf(cmd.input?.marker) + 1;
      const end = lineOf(cmd.end) >= 0 ? lineOf(cmd.end) : term.buffer.active.length;
      return start > 0 && end > start ? readLines(term, start, end) : '';
    },
    dispose() {
      clearHighlight();
      for (const d of disposables) {
        d.dispose();
      }
      for (const c of commands) {
        c.decoration?.dispose();
      }
      commands.length = 0;
    },
  };
}
