import { describe, expect, it } from 'vitest';
import { pickStickyCommand } from './sticky-command';
import type { StickyCandidate } from './sticky-command';

const cmds: StickyCandidate[] = [
  { promptLine: 0, endLine: 5, command: 'git status' },
  { promptLine: 5, endLine: 40, command: 'npm test' },
  { promptLine: 40, endLine: undefined, command: 'npm run dev' },
];

describe('pickStickyCommand', () => {
  it('shows the command whose output fills the top of the view', () => {
    expect(pickStickyCommand(cmds, 10)).toBe(1);
    expect(pickStickyCommand(cmds, 39)).toBe(1);
    expect(pickStickyCommand(cmds, 2)).toBe(0);
  });

  it('shows nothing when the prompt itself is in view or the output ended above', () => {
    expect(pickStickyCommand(cmds, 0)).toBeUndefined();
    expect(pickStickyCommand(cmds, 5)).toBeUndefined();
    expect(pickStickyCommand(cmds, 40)).toBeUndefined();
    expect(pickStickyCommand([{ promptLine: 0, endLine: 3, command: 'ls' }], 3)).toBeUndefined();
  });

  it('follows a running command', () => {
    expect(pickStickyCommand(cmds, 500)).toBe(2);
  });

  it('skips ignored commands without falling back to an older one', () => {
    const withClaude: StickyCandidate[] = [...cmds.slice(0, 2), { promptLine: 40, endLine: undefined, command: 'claude --resume x' }];
    expect(pickStickyCommand(withClaude, 100)).toBeUndefined();
    expect(pickStickyCommand([{ promptLine: 0, endLine: 50, command: 'Clear-Host' }], 10)).toBeUndefined();
    expect(pickStickyCommand([{ promptLine: 0, endLine: 50, command: undefined }], 10)).toBeUndefined();
  });

  it('handles no commands', () => {
    expect(pickStickyCommand([], 10)).toBeUndefined();
  });
});
