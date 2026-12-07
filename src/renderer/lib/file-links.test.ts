import { describe, expect, it } from 'vitest';
import { resolvePath } from './file-links';

describe('resolvePath', () => {
  it('joins relative paths to the cwd', () => {
    expect(resolvePath('C:\\proj', 'src/app.ts')).toBe('C:\\proj\\src\\app.ts');
    expect(resolvePath('C:\\proj\\', '.\\src\\.\\app.ts')).toBe('C:\\proj\\src\\app.ts');
  });

  it('handles .. without going above the drive', () => {
    expect(resolvePath('C:\\proj\\sub', '..\\app.ts')).toBe('C:\\proj\\app.ts');
    expect(resolvePath('C:\\a', '..\\..\\..\\x.ts')).toBe('C:\\x.ts');
  });

  it('keeps absolute paths', () => {
    expect(resolvePath('C:\\proj', 'D:/other/x.ts')).toBe('D:\\other\\x.ts');
    expect(resolvePath('', 'C:\\x\\app.ts')).toBe('C:\\x\\app.ts');
  });

  it('gives up without a usable folder', () => {
    expect(resolvePath('', 'src/app.ts')).toBeUndefined();
    expect(resolvePath('/home/noom', 'app.ts')).toBeUndefined();
    expect(resolvePath('C:\\', '..')).toBeUndefined();
  });
});
