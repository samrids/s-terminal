import { describe, expect, it } from 'vitest';
import { isClaudeSessionId } from './types';

describe('isClaudeSessionId', () => {
  it('accepts plain ids', () => {
    expect(isClaudeSessionId('3f2b9c1e-7a4d-4e0b-9d2a-1c5e8f7a6b3d')).toBe(true);
    expect(isClaudeSessionId('a_b-C9')).toBe(true);
  });

  it('rejects anything that could do more when typed into a shell', () => {
    expect(isClaudeSessionId('')).toBe(false);
    expect(isClaudeSessionId('abc; rm -rf ~')).toBe(false);
    expect(isClaudeSessionId('$(whoami)')).toBe(false);
    expect(isClaudeSessionId('a'.repeat(65))).toBe(false);
    expect(isClaudeSessionId('abc\n')).toBe(false);
  });
});
