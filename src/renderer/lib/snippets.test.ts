import { describe, expect, it } from 'vitest';
import { SNIPPET_LIMITS } from '../../shared/types';
import type { Snippet } from '../../shared/types';
import { cleanSnippets, matchSnippets, snippetPreview, snippetQuery } from './snippets';

const s = (id: string, name: string, text: string, run?: boolean): Snippet => (run ? { id, name, text, run } : { id, name, text });

describe('snippetQuery', () => {
  it('is the text after a leading >', () => {
    expect(snippetQuery('>')).toBe('');
    expect(snippetQuery('  >test ')).toBe('test ');
    expect(snippetQuery('app.tsx')).toBeUndefined();
    expect(snippetQuery('a>b')).toBeUndefined();
  });
});

describe('cleanSnippets', () => {
  it('drops empty text and duplicate ids, names default to the first line', () => {
    const out = cleanSnippets([
      s('a', '  Tests ', 'npm test', true),
      s('b', '', '\n  run the tests\nthen fix them'),
      s('c', 'empty', '   \n '),
      s('a', 'dup', 'x'),
    ]);
    expect(out).toEqual([s('a', 'Tests', 'npm test', true), s('b', 'run the tests', '\n  run the tests\nthen fix them')]);
  });

  it('keeps run only when set and cuts to the limits', () => {
    const out = cleanSnippets([{ id: 'a', name: 'n'.repeat(500), text: 't'.repeat(SNIPPET_LIMITS.text + 5), run: false }]);
    expect(out[0].name).toHaveLength(SNIPPET_LIMITS.name);
    expect(out[0].text).toHaveLength(SNIPPET_LIMITS.text);
    expect('run' in out[0]).toBe(false);
    const many = Array.from({ length: SNIPPET_LIMITS.count + 3 }, (_, i) => s(`s${i}`, '', 'x'));
    expect(cleanSnippets(many)).toHaveLength(SNIPPET_LIMITS.count);
  });
});

describe('snippetPreview', () => {
  it('shows the first line and marks more', () => {
    expect(snippetPreview('npm test')).toBe('npm test');
    expect(snippetPreview('one\ntwo')).toBe('one …');
    expect(snippetPreview('abcdef', 4)).toBe('abc…');
  });
});

describe('matchSnippets', () => {
  const project = { project: 'web', snippets: [s('p1', 'Run tests', 'npm test'), s('p2', 'Dev server', 'npm run dev')] };
  const global = { snippets: [s('g1', 'Compact', '/compact'), s('g2', 'Review', 'Review the diff and list bugs')] };

  it('lists everything in source order with nothing typed', () => {
    expect(matchSnippets('', [project, global]).map((i) => i.snippet.id)).toEqual(['p1', 'p2', 'g1', 'g2']);
    expect(matchSnippets('', [project, global])[0].project).toBe('web');
  });

  it('matches names fuzzily before text that contains the query', () => {
    const ids = matchSnippets('rt', [project, global]).map((i) => i.snippet.id);
    expect(ids[0]).toBe('p1');
    // "bugs" is only in g2's text.
    const text = matchSnippets('bugs', [project, global]);
    expect(text.map((i) => i.snippet.id)).toEqual(['g2']);
    expect(text[0].match.indices).toEqual([]);
  });

  it('keeps / as typed (Claude Code commands)', () => {
    expect(matchSnippets('/comp', [global]).map((i) => i.snippet.id)).toEqual(['g1']);
  });
});
