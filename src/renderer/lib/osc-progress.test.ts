import { describe, expect, it } from 'vitest';
import { parseProgress } from './osc-progress';

describe('parseProgress', () => {
  it('reads the states', () => {
    expect(parseProgress('4;1;50')).toEqual({ state: 'normal', value: 50 });
    expect(parseProgress('4;2;10')).toEqual({ state: 'error', value: 10 });
    expect(parseProgress('4;3')).toEqual({ state: 'indeterminate', value: 0 });
    expect(parseProgress('4;4;80;')).toEqual({ state: 'paused', value: 80 });
  });

  it('caps the value at 100', () => {
    expect(parseProgress('4;1;999')).toEqual({ state: 'normal', value: 100 });
  });

  it('clears on state 0 and unknown states', () => {
    expect(parseProgress('4;0')).toBeUndefined();
    expect(parseProgress('4;0;0')).toBeUndefined();
    expect(parseProgress('4;7;5')).toBeUndefined();
  });

  it('ignores other OSC 9 bodies', () => {
    expect(parseProgress('9;C:\\Users')).toBeNull();
    expect(parseProgress('4;1;5000')).toBeNull();
    expect(parseProgress('hello')).toBeNull();
  });
});
