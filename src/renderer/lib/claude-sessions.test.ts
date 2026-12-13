import { describe, expect, it } from 'vitest';
import type { ClaudeSessionInfo } from '../../shared/types';
import { matchSessions, sessionAge, sessionFolder, sessionSource } from './claude-sessions';

const session = (id: string, title: string | null, extra: Partial<ClaudeSessionInfo> = {}): ClaudeSessionInfo => ({
  id,
  title,
  cwd: 'D:\\work\\app',
  cwdExists: true,
  branch: null,
  modified: 0,
  entrypoint: 'cli',
  ...extra,
});

describe('sessionAge', () => {
  const now = new Date(2026, 11, 13, 15, 0).getTime();
  it('counts minutes and hours, then days, then shows the date', () => {
    expect(sessionAge(now - 20_000, now)).toBe('just now');
    expect(sessionAge(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(sessionAge(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(sessionAge(new Date(2026, 11, 12, 9, 0).getTime(), now)).toBe('yesterday');
    expect(sessionAge(new Date(2026, 11, 9, 9, 0).getTime(), now)).toBe('4 days ago');
    expect(sessionAge(new Date(2026, 10, 2, 9, 0).getTime(), now)).toBe('2 Nov');
    expect(sessionAge(new Date(2025, 10, 2, 9, 0).getTime(), now)).toBe('2 Nov 2025');
  });
});

describe('sessionFolder', () => {
  it('is relative to the project, case-insensitively', () => {
    expect(sessionFolder('D:\\work\\app', 'D:\\work\\app\\')).toBe('');
    expect(sessionFolder('d:\\WORK\\app\\api\\src', 'D:\\work\\app')).toBe('api\\src');
    expect(sessionFolder('D:\\work\\application', 'D:\\work\\app')).toBe('D:\\work\\application');
  });
});

describe('sessionSource', () => {
  it('names VS Code and the Claude app, not the CLI', () => {
    expect(sessionSource('claude-vscode')).toBe('VS Code');
    expect(sessionSource('claude-desktop')).toBe('Claude app');
    expect(sessionSource('cli')).toBe('');
    expect(sessionSource(null)).toBe('');
  });
});

describe('matchSessions', () => {
  const list = [
    session('a', 'Fix login page'),
    session('b', null, { branch: 'feat/login' }),
    session('c', 'Thai font fallback', { cwd: 'D:\\work\\app\\api' }),
  ];
  it('keeps every session newest first without a query', () => {
    expect(matchSessions('', list, 'D:\\work\\app').map((m) => m.session.id)).toEqual(['a', 'b', 'c']);
  });
  it('matches titles, then branches and folders', () => {
    expect(matchSessions('login', list, 'D:\\work\\app').map((m) => m.session.id)).toEqual(['a', 'b']);
    expect(matchSessions('api', list, 'D:\\work\\app').map((m) => m.session.id)).toEqual(['c']);
    expect(matchSessions('untitled', list, 'D:\\work\\app').map((m) => m.session.id)).toEqual(['b']);
  });
});
