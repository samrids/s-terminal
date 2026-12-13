import { describe, expect, it } from 'vitest';
import { diffStats } from './diff-stats';

describe('diffStats', () => {
  it('is zero for equal texts', () => {
    expect(diffStats('a\nb\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
  });

  it('counts a new file and a deleted one', () => {
    expect(diffStats('', 'one\ntwo\nthree\n')).toEqual({ added: 3, removed: 0 });
    expect(diffStats('one\ntwo\n', '')).toEqual({ added: 0, removed: 2 });
  });

  it('counts a changed line on both sides', () => {
    expect(diffStats('a\nhello world\nc\n', 'a\nhello there\nc\n')).toEqual({ added: 1, removed: 1 });
  });

  it('counts inserted and deleted lines', () => {
    expect(diffStats('a\nb\nc\n', 'a\nb\nnew 1\nnew 2\nc\n')).toEqual({ added: 2, removed: 0 });
    expect(diffStats('a\nb\nc\nd\n', 'a\nd\n')).toEqual({ added: 0, removed: 2 });
  });

  it('handles Thai text', () => {
    expect(diffStats('สวัสดี\nครับ\n', 'สวัสดี\nค่ะ\n')).toEqual({ added: 1, removed: 1 });
  });
});
