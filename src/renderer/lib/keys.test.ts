import { describe, expect, it } from 'vitest';
import { shortcutKey } from './keys';

describe('shortcutKey', () => {
  it('takes a Latin letter from key', () => {
    expect(shortcutKey({ key: 'T', code: 'KeyT' })).toBe('t');
    // AZERTY: the letter wins over the position.
    expect(shortcutKey({ key: 'a', code: 'KeyQ' })).toBe('a');
  });

  it('falls back to the key position with the Thai layout', () => {
    expect(shortcutKey({ key: 'ะ', code: 'KeyT' })).toBe('t');
    expect(shortcutKey({ key: 'ฝ', code: 'Slash' })).toBe('/');
    expect(shortcutKey({ key: 'ม', code: 'Comma' })).toBe(',');
  });

  it('maps zoom keys to = and -', () => {
    expect(shortcutKey({ key: '+', code: 'Equal' })).toBe('=');
    expect(shortcutKey({ key: '+', code: 'NumpadAdd' })).toBe('=');
    expect(shortcutKey({ key: '-', code: 'NumpadSubtract' })).toBe('-');
    expect(shortcutKey({ key: 'จ', code: 'Digit0' })).toBe('0');
  });

  it('lower-cases other keys', () => {
    expect(shortcutKey({ key: 'Tab', code: 'Tab' })).toBe('tab');
    expect(shortcutKey({ key: 'ArrowUp', code: 'ArrowUp' })).toBe('arrowup');
  });
});
