import { describe, expect, it } from 'vitest';
import { parseMark, unescapeValue } from './command-marks';

describe('unescapeValue', () => {
  it('undoes VS Code escaping', () => {
    expect(unescapeValue('git commit -m \\x22hi\\x3b there\\x22')).toBe('git commit -m "hi; there"');
    expect(unescapeValue('cd C:\\\\work')).toBe('cd C:\\work');
    expect(unescapeValue('plain')).toBe('plain');
  });
});

describe('parseMark', () => {
  it('splits the letter and arguments', () => {
    expect(parseMark('A')).toEqual({ kind: 'A', args: [] });
    expect(parseMark('D;1')).toEqual({ kind: 'D', args: ['1'] });
    expect(parseMark('E;ls\\x3b pwd;nonce')).toEqual({ kind: 'E', args: ['ls\\x3b pwd', 'nonce'] });
    expect(parseMark('P;Cwd=C:\\x')).toEqual({ kind: 'P', args: ['Cwd=C:\\x'] });
  });

  it('rejects anything that is not one capital letter', () => {
    expect(parseMark('')).toBeUndefined();
    expect(parseMark('a')).toBeUndefined();
    expect(parseMark('AB;1')).toBeUndefined();
  });
});
