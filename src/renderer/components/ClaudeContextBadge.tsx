import { contextPercent, describeContext } from '../store/claude-context-store';
import type { ClaudeContext } from '../store/claude-context-store';

interface Props {
  context: ClaudeContext | undefined;
  /** Shown only from this percent up (tabs keep it out of the way until it matters). */
  minPercent?: number;
}

/** "62%": how full Claude's context is. Amber from 70 %, red from 85 %. */
export function ClaudeContextBadge({ context, minPercent = 0 }: Props) {
  if (!context) {
    return null;
  }
  const pct = contextPercent(context);
  if (pct < minPercent) {
    return null;
  }
  const level = pct >= 85 ? ' high' : pct >= 70 ? ' warn' : '';
  const title = describeContext(context);
  return (
    <span className={`claude-context${level}`} title={title} aria-label={title}>
      {pct}%
    </span>
  );
}
