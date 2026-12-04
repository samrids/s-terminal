import { FlowControl } from '../../shared/types';

type DataHandler = (data: string) => void;
type ExitHandler = (exitCode: number) => void;

interface Entry {
  onData?: DataHandler;
  onExit?: ExitHandler;
  /** Data that arrived before a handler was attached (e.g. the first prompt). */
  pending: string[];
  pendingExit?: number;
  /** VS Code AckDataBufferer: ack in CharCountAckSize chunks. */
  unsentAck: number;
}

const entries = new Map<string, Entry>();
let started = false;

function entry(id: string): Entry {
  let e = entries.get(id);
  if (!e) {
    e = { pending: [], unsentAck: 0 };
    entries.set(id, e);
  }
  return e;
}

/** Subscribes once to main-process PTY events and routes them by sessionId. */
export function startPtyBus(): void {
  if (started) {
    return;
  }
  started = true;
  window.nterm.pty.onData((id, data) => {
    const e = entry(id);
    if (e.onData) {
      e.onData(data);
    } else {
      e.pending.push(data);
    }
  });
  window.nterm.pty.onExit((id, code) => {
    const e = entry(id);
    if (e.onExit) {
      e.onExit(code);
      entries.delete(id);
    } else {
      e.pendingExit = code;
    }
  });
}

export function attachSession(id: string, onData: DataHandler, onExit: ExitHandler): () => void {
  const e = entry(id);
  e.onData = onData;
  e.onExit = onExit;
  for (const d of e.pending.splice(0)) {
    onData(d);
  }
  if (e.pendingExit !== undefined) {
    onExit(e.pendingExit);
    entries.delete(id);
  }
  return () => {
    entries.delete(id);
  };
}

/** Call after xterm has processed `charCount` chars of PTY output. */
export function ackData(id: string, charCount: number): void {
  const e = entries.get(id);
  if (!e) {
    return;
  }
  e.unsentAck += charCount;
  while (e.unsentAck > FlowControl.CharCountAckSize) {
    e.unsentAck -= FlowControl.CharCountAckSize;
    window.nterm.pty.ack(id, FlowControl.CharCountAckSize);
  }
}
