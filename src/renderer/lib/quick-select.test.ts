import { describe, expect, it } from 'vitest';
import { findQuickMatches, LABEL_ALPHABET, quickLabels } from './quick-select';

const texts = (line: string): string[] => findQuickMatches(line).map((m) => m.text);

describe('findQuickMatches', () => {
  it('finds URLs without the sentence punctuation after them', () => {
    expect(texts('see https://github.com/samrids/s-terminal/pull/12.')).toEqual(['https://github.com/samrids/s-terminal/pull/12']);
    expect(texts('(https://en.wikipedia.org/wiki/Thai_(language))')).toEqual(['https://en.wikipedia.org/wiki/Thai_(language)']);
  });

  it('finds Windows and relative paths', () => {
    expect(texts('Update(src/renderer/App.tsx)')).toEqual(['src/renderer/App.tsx']);
    expect(texts('at C:\\Users\\me\\app.ts:12:5 and .\\build.ps1')).toEqual(['C:\\Users\\me\\app.ts:12:5', '.\\build.ps1']);
    expect(texts('~/projects/x')).toEqual(['~/projects/x']);
  });

  it('finds git hashes, UUIDs, IPs and long numbers', () => {
    expect(texts('089616e feat: sticky command header')).toEqual(['089616e']);
    expect(texts('session 3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f resumed')).toEqual(['3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f']);
    expect(texts('listening on 192.168.1.20:8080, pid 41236')).toEqual(['192.168.1.20:8080', '41236']);
  });

  it('keeps matches apart and in order', () => {
    expect(texts('a35f809..089616e  main -> main')).toEqual(['a35f809', '089616e']);
    expect(findQuickMatches('x src/a.ts y').map((m) => [m.start, m.end])).toEqual([[2, 10]]);
  });

  it('ignores plain words, short numbers and lone slashes', () => {
    expect(texts('Tests 74 passed, run it / then go')).toEqual([]);
    expect(texts('ภาษาไทย ทำงาน 123')).toEqual([]);
  });
});

describe('quickLabels', () => {
  it('uses single letters while they last', () => {
    expect(quickLabels(3)).toEqual(['a', 's', 'd']);
    expect(quickLabels(LABEL_ALPHABET.length)).toHaveLength(LABEL_ALPHABET.length);
  });

  it('switches every label to two letters, so none is a prefix of another', () => {
    const labels = quickLabels(LABEL_ALPHABET.length + 1);
    expect(labels).toHaveLength(LABEL_ALPHABET.length + 1);
    expect(labels.every((l) => l.length === 2)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
