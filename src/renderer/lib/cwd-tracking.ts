import type { IDisposable, Terminal } from '@xterm/xterm';

/**
 * Listen for working-directory reports from the shell:
 *  - OSC 9;9;"<path>"  (Windows Terminal / ConEmu; emitted by our PowerShell + cmd integration)
 *  - OSC 7;file://host/<path>  (common on Unix shells, e.g. inside WSL)
 */
export function registerCwdTracking(term: Terminal, onCwd: (path: string) => void): IDisposable {
  const osc9 = term.parser.registerOscHandler(9, (data) => {
    if (!data.startsWith('9;')) {
      return false; // Other OSC 9 uses (notifications, progress) are not ours.
    }
    const path = data.slice(2).replace(/^"(.*)"$/, '$1').trim();
    if (path) {
      onCwd(path);
    }
    return true;
  });
  const osc7 = term.parser.registerOscHandler(7, (data) => {
    try {
      const url = new URL(data);
      if (url.protocol === 'file:') {
        let path = decodeURIComponent(url.pathname);
        if (/^\/[A-Za-z]:/.test(path)) {
          path = path.slice(1).replace(/\//g, '\\');
        }
        onCwd(path);
      }
    } catch {
      // Not a URL; ignore.
    }
    return true;
  });
  return {
    dispose() {
      osc9.dispose();
      osc7.dispose();
    },
  };
}
