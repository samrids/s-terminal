import { describe, expect, it } from 'vitest';
import { fromDisplay, toDisplay } from './thai-display';

const NIKHAHIT = '\u0E4D';
const AA = '\u0E32';

describe('toDisplay', () => {
  it('moves the NIKHAHIT before the tone mark and keeps SARA AA in its own cell', () => {
    expect(toDisplay('น้ำ')).toBe(`น${NIKHAHIT}\u0E49${AA}`);
    expect(toDisplay('ทำ')).toBe(`ท${NIKHAHIT}${AA}`);
  });

  it('handles every tone mark and several words', () => {
    const text = 'น้ำท่วม น้ำอดน้ำใจ ทำ ค่ำ ซ้ำ ต่ำ ก๊ำ ก๋ำ';
    const out = toDisplay(text);
    expect(out).not.toContain('\u0E33');
    expect(fromDisplay(out)).toBe(text);
  });

  it('keeps the cell count: one non-combining character per SARA AM', () => {
    const cells = (s: string): number => [...s].filter((c) => !/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(c)).length;
    for (const word of ['น้ำ', 'ทำ', 'ดำน้ำ', 'ทำงาน']) {
      expect(cells(toDisplay(word))).toBe(cells(word));
    }
  });

  it('leaves text without SARA AM, escape sequences and a lone SARA AM alone', () => {
    expect(toDisplay('\x1b[31mสวัสดี\x1b[0m')).toBe('\x1b[31mสวัสดี\x1b[0m');
    expect(toDisplay('\u0E33abc')).toBe('\u0E33abc');
    expect(toDisplay('a\u0E49\u0E33')).toBe('a\u0E49\u0E33');
  });

  it('is idempotent', () => {
    const once = toDisplay('น้ำท่วม');
    expect(toDisplay(once)).toBe(once);
  });
});

describe('fromDisplay', () => {
  it('leaves text without NIKHAHIT alone', () => {
    expect(fromDisplay('hello ทดสอบ')).toBe('hello ทดสอบ');
  });
});
