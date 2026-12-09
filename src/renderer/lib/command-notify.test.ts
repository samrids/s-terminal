import { describe, expect, it } from 'vitest';
import { COMMAND_NOTIFY_MIN_MS, commandProgram, commandToast, formatDuration } from './command-notify';

describe('commandProgram', () => {
  it('takes the first word without path, quotes or extension', () => {
    expect(commandProgram('npm run build')).toBe('npm');
    expect(commandProgram('  Claude --resume abc')).toBe('claude');
    expect(commandProgram('& "C:\\Program Files\\nodejs\\npm.cmd" test')).toBe('npm');
    expect(commandProgram("'C:\\tools\\claude.exe'")).toBe('claude');
    expect(commandProgram('.\\build.ps1 -Release')).toBe('build');
    expect(commandProgram('')).toBe('');
  });
});

describe('formatDuration', () => {
  it('reads naturally', () => {
    expect(formatDuration(15_400)).toBe('15 s');
    expect(formatDuration(120_000)).toBe('2 min');
    expect(formatDuration(125_000)).toBe('2 min 5 s');
    expect(formatDuration(3_780_000)).toBe('1 h 3 min');
    expect(formatDuration(7_200_000)).toBe('2 h');
  });
});

describe('commandToast', () => {
  it('only for commands of at least 15 s', () => {
    expect(commandToast('npm test', 0, COMMAND_NOTIFY_MIN_MS - 1)).toBeUndefined();
    expect(commandToast('npm test', 0, COMMAND_NOTIFY_MIN_MS)).toEqual({ title: '✓ Command finished', body: 'npm test · 15 s' });
  });

  it('says whether it failed', () => {
    expect(commandToast('npm run build', 1, 60_000)?.title).toBe('✗ Command failed (exit 1)');
    expect(commandToast('make', undefined, 60_000)?.title).toBe('Command finished');
  });

  it('leaves claude out (it has its own toasts)', () => {
    expect(commandToast('claude', 0, 3_600_000)).toBeUndefined();
    expect(commandToast('claude --resume 1234', 0, 3_600_000)).toBeUndefined();
  });

  it('keeps the command line short and on one line', () => {
    const body = commandToast(`npm run ${'x'.repeat(200)}\n--flag`, 0, 20_000)?.body ?? '';
    expect(body.startsWith('npm run xxx')).toBe(true);
    expect(body).not.toContain('\n');
    expect(body.indexOf('…')).toBe(99);
  });
});
