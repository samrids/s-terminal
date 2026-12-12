import { describe, expect, it } from 'vitest';
import { createDevUrlWatcher, findLocalUrls, MAX_DEV_URLS, stripAnsi } from './dev-ports';

describe('stripAnsi', () => {
  it('removes colors, OSC sequences and cursor moves', () => {
    expect(stripAnsi('\x1b[32m➜\x1b[39m  Local: \x1b[1m5173\x1b[22m')).toBe('➜  Local: 5173');
    expect(stripAnsi('a\x1b]633;C\x07b\x1b]8;;http://x\x1b\\c')).toBe('abc');
    expect(stripAnsi('x\x1b[2Ky\x1b=z')).toBe('xyz');
  });
});

describe('findLocalUrls', () => {
  it('finds Vite, Next and other dev servers', () => {
    expect(findLocalUrls('  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host')).toEqual(['http://localhost:5173']);
    expect(findLocalUrls('- Local:        http://localhost:3000')).toEqual(['http://localhost:3000']);
    expect(findLocalUrls('Now listening on: https://localhost:7001')).toEqual(['https://localhost:7001']);
    expect(findLocalUrls('Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)')).toEqual([
      'http://localhost:8000',
    ]);
    expect(findLocalUrls('Serving on 0.0.0.0:8080 and [::1]:9090')).toEqual(['http://localhost:8080', 'http://localhost:9090']);
  });

  it('reads "listening on port N"', () => {
    expect(findLocalUrls('Server listening on port 4000')).toEqual(['http://localhost:4000']);
    expect(findLocalUrls('App started. Port: 5000')).toEqual(['http://localhost:5000']);
  });

  it('keeps print order and drops duplicates', () => {
    expect(findLocalUrls('localhost:3001 then http://localhost:3000 and localhost:3001')).toEqual([
      'http://localhost:3001',
      'http://localhost:3000',
    ]);
  });

  it('ignores remote hosts, versions and bad ports', () => {
    expect(findLocalUrls('see https://example.com:8443/ and v1.2.3')).toEqual([]);
    expect(findLocalUrls('localhost:99999')).toEqual([]);
    expect(findLocalUrls('127.0.0.1:80.5')).toEqual([]);
  });
});

describe('createDevUrlWatcher', () => {
  it('finds an address split across chunks and with colors inside', () => {
    const seen: string[][] = [];
    const w = createDevUrlWatcher((u) => seen.push(u));
    w.feed('Local: http://local');
    w.feed('host:\x1b[1m5173\x1b[22m/\r\n');
    expect(seen).toEqual([['http://localhost:5173']]);
    w.feed('again http://localhost:5173/\r\n');
    expect(seen).toHaveLength(1);
  });

  it('stops at the limit and clears on reset', () => {
    const seen: string[][] = [];
    const w = createDevUrlWatcher((u) => seen.push(u));
    for (let i = 0; i < MAX_DEV_URLS + 2; i++) {
      w.feed(`localhost:${3000 + i}\n`);
    }
    expect(seen.at(-1)).toHaveLength(MAX_DEV_URLS);
    w.reset();
    expect(seen.at(-1)).toEqual([]);
    const count = seen.length;
    w.reset();
    expect(seen).toHaveLength(count);
  });
});
