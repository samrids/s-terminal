type Listener = (name: string | null) => void;

const listeners = new Map<string, Set<Listener>>();
let started = false;

const key = (dir: string): string => dir.replace(/[\\/]+$/, '').toLowerCase();

function start(): void {
  if (started) {
    return;
  }
  started = true;
  window.nterm.fs.onChanged((dir, name) => {
    for (const cb of listeners.get(key(dir)) ?? []) {
      cb(name);
    }
  });
}

/**
 * Get told when something inside `dir` (not recursive) is created, changed, renamed or deleted.
 * Main keeps one OS watcher per folder no matter how many listeners there are.
 */
export function watchDir(dir: string, cb: Listener): () => void {
  start();
  const k = key(dir);
  let set = listeners.get(k);
  if (!set) {
    set = new Set();
    listeners.set(k, set);
  }
  set.add(cb);
  window.nterm.fs.watchDir(dir);
  return () => {
    set.delete(cb);
    if (set.size === 0) {
      listeners.delete(k);
    }
    window.nterm.fs.unwatchDir(dir);
  };
}

export function dirname(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i > 0 ? path.slice(0, i) : path;
}

export function basename(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i >= 0 ? path.slice(i + 1) : path;
}
