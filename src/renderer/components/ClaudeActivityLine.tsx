import { describeActivity } from '../store/claude-status-store';
import type { ClaudeStatus } from '../store/claude-status-store';

interface Props {
  status: ClaudeStatus | undefined;
}

/** Under a terminal in the sidebar while Claude works: what it is doing, e.g. "Bash · Run the tests". */
export function ClaudeActivityLine({ status }: Props) {
  if (status?.state !== 'working' || !status.activity) {
    return null;
  }
  const text = describeActivity(status.activity);
  return (
    <div className={`side-tab-activity${status.activity.tool ? '' : ' thinking'}`} title={`Claude: ${text}`}>
      {text}
    </div>
  );
}
