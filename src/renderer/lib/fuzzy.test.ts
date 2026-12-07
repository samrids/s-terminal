import { describe, expect, it } from 'vitest';
import { fuzzyMatch, normalizeQuery } from './fuzzy';

describe('normalizeQuery', () => {
  it('drops spaces, lower-cases and uses Windows separators', () => {
    expect(normalizeQuery(' Src/App .tsx ')).toBe('src\\app.tsx');
  });
});

describe('fuzzyMatch', () => {
  it('matches characters in order, case-insensitively', () => {
    expect(fuzzyMatch('app', 'App.tsx')?.indices).toEqual([0, 1, 2]);
    expect(fuzzyMatch('xyz', 'App.tsx')).toBeUndefined();
    expect(fuzzyMatch('ppa', 'App.tsx')).toBeUndefined();
  });

  it('matches everything with an empty query', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, indices: [] });
  });

  it('prefers word starts', () => {
    expect(fuzzyMatch('wsst', 'workspace-store.ts')?.indices).toEqual([0, 4, 10, 11]);
    const m = fuzzyMatch('ws', 'workspace-store.ts');
    expect(m?.indices).toEqual([0, 10]);
  });

  it('ranks closer matches higher', () => {
    const exact = fuzzyMatch('sidebar', 'Sidebar.tsx');
    const spread = fuzzyMatch('sidebar', 'scripts\\idle-debug-bar.ts');
    expect(exact && spread && exact.score > spread.score).toBe(true);
  });
});
