import { describeActivity } from '../store/claude-status-store';
import type { ClaudeStatus } from '../store/claude-status-store';

interface Props {
  status: ClaudeStatus | undefined;
  /** Shown before the tooltip text, e.g. a terminal's name in a project summary. */
  prefix?: string;
}

/** Claude's status in a terminal: spinner (working), amber dot (waiting for you), green check (done). */
export function ClaudeStatusIcon({ status, prefix }: Props) {
  if (!status) {
    return null;
  }
  const text =
    status.state === 'working'
      ? status.activity
        ? `Claude: ${describeActivity(status.activity)}`
        : 'Claude is working'
      : status.state === 'waiting'
        ? (status.detail ?? 'Claude is waiting for you')
        : 'Claude finished (not seen yet)';
  const title = prefix ? `${prefix}: ${text}` : text;
  return (
    <span className={`claude-status ${status.state}`} title={title} role="img" aria-label={title}>
      {status.state === 'done' ? '✓' : null}
    </span>
  );
}
