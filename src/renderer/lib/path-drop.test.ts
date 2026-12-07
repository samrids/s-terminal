import { describe, expect, it } from 'vitest';
import { formatPathForShell, toWslPath } from './path-drop';

describe('toWslPath', () => {
  it('maps drive paths to /mnt/<drive>', () => {
    expect(toWslPath('C:\\Users\\noom\\app.ts')).toBe('/mnt/c/Users/noom/app.ts');
    expect(toWslPath('D:/work')).toBe('/mnt/d/work');
    expect(toWslPath('C:\\')).toBe('/mnt/c');
    expect(toWslPath('C:')).toBe('/mnt/c');
  });

  it('maps \\\\wsl$ paths to the path inside the distro', () => {
    expect(toWslPath('\\\\wsl$\\Ubuntu\\home\\noom')).toBe('/home/noom');
    expect(toWslPath('\\\\wsl.localhost\\Ubuntu')).toBe('/');
  });
});

describe('formatPathForShell', () => {
  it('leaves plain paths unquoted', () => {
    expect(formatPathForShell('C:\\src\\app.ts', 'pwsh')).toBe('C:\\src\\app.ts');
    expect(formatPathForShell('C:\\src\\app.ts', 'cmd')).toBe('C:\\src\\app.ts');
    expect(formatPathForShell('C:\\src\\app.ts', 'wsl')).toBe('/mnt/c/src/app.ts');
  });

  it('quotes for PowerShell with single quotes, doubling them', () => {
    expect(formatPathForShell('C:\\My Files\\a.txt', 'powershell')).toBe("'C:\\My Files\\a.txt'");
    expect(formatPathForShell("C:\\it's\\a.txt", 'pwsh')).toBe("'C:\\it''s\\a.txt'");
    expect(formatPathForShell('C:\\$env\\a.txt', 'pwsh')).toBe("'C:\\$env\\a.txt'");
  });

  it('quotes for cmd with double quotes', () => {
    expect(formatPathForShell('C:\\My Files\\a.txt', 'cmd')).toBe('"C:\\My Files\\a.txt"');
    expect(formatPathForShell('C:\\a&b\\x', 'cmd')).toBe('"C:\\a&b\\x"');
  });

  it('quotes for bash in WSL, escaping single quotes', () => {
    expect(formatPathForShell('C:\\My Files\\a.txt', 'wsl')).toBe("'/mnt/c/My Files/a.txt'");
    expect(formatPathForShell("C:\\it's", 'wsl')).toBe("'/mnt/c/it'\\''s'");
  });

  it('keeps Thai names unquoted (no special characters)', () => {
    expect(formatPathForShell('C:\\งาน\\ไฟล์.txt', 'pwsh')).toBe('C:\\งาน\\ไฟล์.txt');
  });
});
