import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * Progress reported by the running program with OSC 9;4 (ConEmu's sequence, also used by
 * Windows Terminal, Ghostty and iTerm2; e.g. winget). Shown as a bar on the tab.
 */
export interface TermProgress {
  state: 'normal' | 'error' | 'indeterminate' | 'paused';
  /** 0-100 (ignored when indeterminate). */
  value: number;
}

const STATES: Record<string, TermProgress['state'] | undefined> = {
  '1': 'normal',
  '2': 'error',
  '3': 'indeterminate',
  '4': 'paused',
};

/** Parses the body of an OSC 9 sequence. null = not a progress report; undefined = progress cleared. */
export function parseProgress(data: string): TermProgress | undefined | null {
  const m = /^4;(\d)(?:;(\d{0,3}))?;?$/.exec(data);
  if (!m) {
    return null;
  }
  const state = STATES[m[1] ?? ''];
  if (!state) {
    return undefined; // 0 = remove (unknown states also clear, like Windows Terminal)
  }
  return { state, value: Math.min(100, Number(m[2] || 0)) };
}

/** Calls `onProgress` with each OSC 9;4 report (undefined = cleared). Other OSC 9 uses pass through. */
export function registerProgress(term: Terminal, onProgress: (p: TermProgress | undefined) => void): IDisposable {
  return term.parser.registerOscHandler(9, (data) => {
    const p = parseProgress(data);
    if (p === null) {
      return false;
    }
    onProgress(p);
    return true;
  });
}
