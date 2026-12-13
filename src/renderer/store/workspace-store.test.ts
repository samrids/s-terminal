import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, Project } from '../../shared/types';
import { resumeCommand } from '../lib/claude-resume';
import {
  effectiveColor,
  folderName,
  samePath,
  stripStatusGlyph,
  tabsOf,
  useWorkspace,
  type Tab,
} from './workspace-store';

function tab(id: string, projectId: string | null, order: number, extra: Partial<Tab> = {}): Tab {
  return {
    id,
    projectId,
    title: id,
    autoTitle: id,
    renamed: false,
    cwd: 'C:\\proj',
    shell: 'pwsh',
    pinned: false,
    order,
    started: true,
    dirty: false,
    ...extra,
  };
}

const project: Project = { id: 'p1', name: 'proj', path: 'C:\\proj', collapsed: false, order: 0 };

describe('stripStatusGlyph', () => {
  it("drops Claude Code's status glyph", () => {
    expect(stripStatusGlyph('✳ Fix login bug')).toBe('Fix login bug');
    expect(stripStatusGlyph('◑ Fix login bug')).toBe('Fix login bug');
    expect(stripStatusGlyph('⠋ Working')).toBe('Working');
    expect(stripStatusGlyph('· แก้บั๊ก')).toBe('แก้บั๊ก');
  });

  it('keeps titles without a glyph', () => {
    expect(stripStatusGlyph('Fix login bug')).toBe('Fix login bug');
    expect(stripStatusGlyph('✳')).toBe('✳');
    expect(stripStatusGlyph('C:\\proj')).toBe('C:\\proj');
  });
});

describe('path helpers', () => {
  it('folderName takes the last segment', () => {
    expect(folderName('C:\\work\\frontend\\')).toBe('frontend');
    expect(folderName('/home/noom/app')).toBe('app');
    expect(folderName('C:\\')).toBe('C:');
  });

  it('samePath ignores case and trailing separators', () => {
    expect(samePath('C:\\Work\\App\\', 'c:\\work\\app')).toBe(true);
    expect(samePath('C:\\work\\app', 'C:\\work\\apps')).toBe(false);
  });
});

describe('colors', () => {
  it('tab color wins over the project color, which wins over Peacock', () => {
    const peacock = { p1: '#00ff00' };
    expect(effectiveColor(tab('a', 'p1', 0), [project], peacock)).toBe('#00ff00');
    expect(effectiveColor(tab('a', 'p1', 0), [{ ...project, color: '#ff0000' }], peacock)).toBe('#ff0000');
    expect(effectiveColor(tab('a', 'p1', 0, { color: '#0000ff' }), [project], peacock)).toBe('#0000ff');
    expect(effectiveColor(tab('a', null, 0), [project], peacock)).toBeUndefined();
  });
});

describe('workspace store', () => {
  beforeEach(() => {
    // closeTab forgets the tab's kept output through main.
    vi.stubGlobal('window', { nterm: { scrollback: { delete: vi.fn() } } });
    useWorkspace.setState({
      projects: [project],
      tabs: [tab('a', 'p1', 0), tab('b', 'p1', 1), tab('c', 'p1', 2), tab('u', null, 0)],
      activeTabId: 'b',
      activeProjectId: 'p1',
    });
  });

  const order = (): string[] => tabsOf(useWorkspace.getState().tabs, 'p1').map((t) => t.id);

  it('setProjectSnippets saves cleaned snippets and drops an empty list', () => {
    const ws = useWorkspace.getState();
    ws.setProjectSnippets('p1', [
      { id: 's1', name: '', text: 'npm run dev', run: true },
      { id: 's2', name: 'empty', text: '  ' },
    ]);
    expect(useWorkspace.getState().projects[0].snippets).toEqual([{ id: 's1', name: 'npm run dev', text: 'npm run dev', run: true }]);
    ws.setProjectSnippets('p1', []);
    expect('snippets' in useWorkspace.getState().projects[0]).toBe(false);
  });

  it('tabsOf keeps one group in order', () => {
    expect(order()).toEqual(['a', 'b', 'c']);
    expect(tabsOf(useWorkspace.getState().tabs, null).map((t) => t.id)).toEqual(['u']);
  });

  it('moveTab puts a tab before another or at the end', () => {
    useWorkspace.getState().moveTab('c', 'a');
    expect(order()).toEqual(['c', 'a', 'b']);
    useWorkspace.getState().moveTab('c');
    expect(order()).toEqual(['a', 'b', 'c']);
  });

  it('closing the active tab activates the one to its right', () => {
    useWorkspace.getState().closeTab('b');
    expect(order()).toEqual(['a', 'c']);
    expect(useWorkspace.getState().activeTabId).toBe('c');
  });

  it('reopenClosedTab brings a terminal back at its old place', () => {
    useWorkspace.getState().closeTab('b');
    const id = useWorkspace.getState().reopenClosedTab();
    expect(id).toBeDefined();
    const ids = order();
    expect(ids).toHaveLength(3);
    expect(ids[1]).toBe(id);
    const back = useWorkspace.getState().tabs.find((t) => t.id === id);
    expect(back?.title).toBe('b');
    // A new tab (new shell), not the old one.
    expect(id).not.toBe('b');
    expect(useWorkspace.getState().activeTabId).toBe(id);
  });

  it('setAutoTitle leaves a renamed tab alone', () => {
    useWorkspace.setState({ tabs: [tab('a', 'p1', 0, { renamed: true, title: 'Mine' })] });
    useWorkspace.getState().setAutoTitle('a', 'claude');
    const a = useWorkspace.getState().tabs[0];
    expect(a?.title).toBe('Mine');
    expect(a?.autoTitle).toBe('claude');
  });

  it('moveFilePath makes open file tabs follow a rename', () => {
    useWorkspace.setState({
      tabs: [
        tab('f1', 'p1', 0, { kind: 'file', filePath: 'C:\\proj\\src\\app.ts', title: 'app.ts' }),
        tab('f2', 'p1', 1, { kind: 'file', filePath: 'C:\\proj\\SRC\\lib\\x.ts', title: 'x.ts' }),
        tab('f3', 'p1', 2, { kind: 'file', filePath: 'C:\\proj\\src2\\y.ts', title: 'y.ts' }),
        tab('f4', 'p1', 3, { kind: 'file', filePath: 'C:\\proj\\src\\b.ts', title: 'Mine', renamed: true }),
      ],
    });
    useWorkspace.getState().moveFilePath('C:\\proj\\src\\', 'C:\\proj\\source');
    const byId = new Map(useWorkspace.getState().tabs.map((t) => [t.id, t]));
    expect(byId.get('f1')?.filePath).toBe('C:\\proj\\source\\app.ts');
    expect(byId.get('f1')?.cwd).toBe('C:\\proj\\source');
    expect(byId.get('f2')?.filePath).toBe('C:\\proj\\source\\lib\\x.ts');
    expect(byId.get('f3')?.filePath).toBe('C:\\proj\\src2\\y.ts');
    expect(byId.get('f4')?.title).toBe('Mine');

    useWorkspace.getState().moveFilePath('C:\\proj\\source\\app.ts', 'C:\\proj\\source\\main.ts');
    const f1 = useWorkspace.getState().tabs.find((t) => t.id === 'f1');
    expect(f1?.title).toBe('main.ts');
  });

  it('openClaudeReview opens one review tab per terminal', () => {
    const ws = useWorkspace.getState();
    const id = ws.openClaudeReview('a');
    const t = useWorkspace.getState().tabs.find((x) => x.id === id);
    expect(t).toMatchObject({ kind: 'diff', projectId: 'p1', diff: { review: 'a' } });
    expect(t?.filePath).toBeUndefined();
    expect(ws.openClaudeReview('a')).toBe(id);
    expect(useWorkspace.getState().activeTabId).toBe(id);
    expect(ws.openClaudeReview('missing')).toBeUndefined();
    // Not saved: diff tabs never are.
    expect(useWorkspace.getState().toPersisted().tabs.some((x) => x.id === id)).toBe(false);
  });

  it('newTab with resumeClaude resumes that session once, whatever the restart setting', () => {
    const ws = useWorkspace.getState();
    const id = ws.newTab({ projectId: 'p1', cwd: 'C:\\proj\\api', resumeClaude: 'abc-123' });
    const t = useWorkspace.getState().tabs.find((x) => x.id === id);
    expect(t).toMatchObject({ cwd: 'C:\\proj\\api', claudeSession: 'abc-123', resumeOnStart: true, startupCommand: 'claude' });
    const settings = { resumeClaude: false } as AppSettings;
    expect(t && resumeCommand(t, settings)).toBe('claude --resume abc-123');
    // Typed: the session is dropped (its SessionStart sets it again) and so is the one-off resume.
    ws.setClaudeSession(id, undefined);
    const after = useWorkspace.getState().tabs.find((x) => x.id === id);
    expect(after?.resumeOnStart).toBeUndefined();
    ws.setClaudeSession(id, 'abc-123');
    const again = useWorkspace.getState().tabs.find((x) => x.id === id);
    expect(again && resumeCommand(again, settings)).toBeUndefined();
    // Not a plain id: ignored.
    const bad = ws.newTab({ projectId: 'p1', resumeClaude: 'x; rm -rf' });
    expect(useWorkspace.getState().tabs.find((x) => x.id === bad)?.claudeSession).toBeUndefined();
  });
});
