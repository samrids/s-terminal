import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ClaudeSessionInfo, Project, Snippet } from '../../shared/types';
import { UNTITLED, matchAllSessions, sessionAge, sessionFolder, sessionQuery, sessionSource } from '../lib/claude-sessions';
import { fuzzyMatch, normalizeQuery } from '../lib/fuzzy';
import { matchSnippets, snippetPreview, snippetQuery } from '../lib/snippets';
import type { SnippetSource } from '../lib/snippets';
import { useConfigStore } from '../store/config-store';
import type { FuzzyMatch } from '../lib/fuzzy';
import { basename } from '../lib/fs-watch';
import { shortcutKey } from '../lib/keys';
import { projectColor, tabsOf, useWorkspace } from '../store/workspace-store';
import type { Tab } from '../store/workspace-store';
import { FileIcon } from './FileIcon';

interface Props {
  onClose(): void;
  onActivateTab(id: string): void;
  onSelectProject(id: string): void;
  onOpenFile(projectId: string, path: string): void;
  /** Paste a snippet into the active terminal. */
  onPasteSnippet(snippet: Snippet): void;
  /** Edit the global snippets (null) or a project's. */
  onEditSnippets(projectId: string | null): void;
  /** Resume a past Claude session in a new terminal of its project. */
  onResumeSession(projectId: string, session: ClaudeSessionInfo): void;
}

/** project id -> its files (relative), kept between openings so the list shows at once. */
const fileCache = new Map<string, { files: string[]; truncated: boolean }>();
/** project id -> its past Claude sessions (newest first), kept like fileCache. */
const sessionCache = new Map<string, ClaudeSessionInfo[]>();

const MAX_TERMINALS = 8;
const MAX_PROJECTS = 5;
const MAX_FILES = 50;
const MAX_SESSIONS = 50;

type Item =
  | { kind: 'tab'; tab: Tab; project?: Project; match: FuzzyMatch }
  | { kind: 'project'; project: Project; match: FuzzyMatch }
  | { kind: 'file'; project: Project; rel: string; match: FuzzyMatch; /** where the file name starts in `rel` */ nameAt: number }
  | { kind: 'snippet'; snippet: Snippet; project?: string; match: FuzzyMatch }
  | { kind: 'session'; session: ClaudeSessionInfo; project: Project; match: FuzzyMatch }
  | { kind: 'edit'; projectId: string | null; label: string };

/** Items ranked by a fuzzy match. */
type Ranked = Exclude<Item, { kind: 'edit' }>;

const SECTION: Record<Item['kind'], string> = {
  tab: 'Terminals',
  project: 'Projects',
  file: 'Files',
  snippet: 'Snippets',
  session: 'Claude sessions',
  edit: 'Manage',
};

/** `text` with the matched characters highlighted; `offset` shifts the match positions. */
export function Highlight({ text, indices, offset = 0 }: { text: string; indices: number[]; offset?: number }) {
  const hits = new Set(indices.map((i) => i - offset));
  if (hits.size === 0) {
    return <>{text}</>;
  }
  const parts: { s: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const hit = hits.has(i);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) {
      last.s += text[i];
    } else {
      parts.push({ s: text[i], hit });
    }
  }
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <span key={i} className="quick-open-hit">
            {p.s}
          </span>
        ) : (
          <Fragment key={i}>{p.s}</Fragment>
        ),
      )}
    </>
  );
}

function best<T extends { match: FuzzyMatch }>(items: T[], max: number): T[] {
  return items.sort((a, b) => b.match.score - a.match.score).slice(0, max);
}

/** File name matches beat matches spread over the folders. */
function matchFile(q: string, rel: string): { match: FuzzyMatch; nameAt: number } | undefined {
  const nameAt = Math.max(rel.lastIndexOf('\\'), rel.lastIndexOf('/')) + 1;
  const inName = fuzzyMatch(q, rel.slice(nameAt));
  if (inName) {
    return { match: { score: inName.score + 20, indices: inName.indices.map((i) => i + nameAt) }, nameAt };
  }
  const anywhere = fuzzyMatch(q, rel);
  return anywhere ? { match: anywhere, nameAt } : undefined;
}

/**
 * Ctrl+P (owner decision 2026-12-06; like VS Code's Quick Open): type to jump to a terminal, a
 * project or a file in any project of the sidebar. Files are matched by name and path only (no
 * content search); git-ignored files are left out. Starting with `>` searches snippets instead
 * (owner decision 2026-12-08): the active terminal's project's own first, then the global ones.
 */
export function QuickOpen({ onClose, onActivateTab, onSelectProject, onOpenFile, onPasteSnippet, onEditSnippets, onResumeSession }: Props) {
  const tabs = useWorkspace((s) => s.tabs);
  const projects = useWorkspace((s) => s.projects);
  const peacock = useWorkspace((s) => s.peacock);
  const activeTabId = useWorkspace((s) => s.activeTabId);
  const globalSnippets = useConfigStore((s) => s.config.snippets);
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const [selected, setSelected] = useState(0);
  /** Projects whose file list has been refreshed since Quick Open opened. */
  const [refreshed, setRefreshed] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);

  // Refresh every project's file list (the cached one shows meanwhile).
  useEffect(() => {
    let alive = true;
    for (const p of projects) {
      const done = (): void => {
        if (alive) {
          setRefreshed((s) => new Set(s).add(p.id));
        }
      };
      window.nterm.fs
        .listFiles(p.path)
        .then((list) => {
          fileCache.set(p.id, list);
          done();
        })
        // A missing folder: no files for it.
        .catch(done);
    }
    return () => {
      alive = false;
    };
  }, [projects]);
  const loading = projects.filter((p) => !refreshed.has(p.id) && !fileCache.has(p.id)).length;

  // `@`: past Claude sessions of every project, read once per opening (the cached ones show meanwhile).
  const wantSessions = sessionQuery(query) !== undefined;
  const [sessionsRead, setSessionsRead] = useState<ReadonlySet<string>>(() => new Set());
  const [now] = useState(() => Date.now());
  useEffect(() => {
    if (!wantSessions) {
      return;
    }
    let alive = true;
    for (const p of projects) {
      const done = (): void => {
        if (alive) {
          setSessionsRead((s) => new Set(s).add(p.id));
        }
      };
      window.nterm.claude
        .sessions(p.path)
        .then((list) => {
          sessionCache.set(p.id, list);
          done();
        })
        .catch(done);
    }
    return () => {
      alive = false;
    };
  }, [wantSessions, projects]);
  const sessionsLoading = projects.filter((p) => !sessionsRead.has(p.id) && !sessionCache.has(p.id)).length;
  /** Claude session id -> the terminal it runs in now. */
  const openIn = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of tabs) {
      if (t.claudeSession && t.kind !== 'file' && t.kind !== 'diff') {
        m.set(t.claudeSession, t.id);
      }
    }
    return m;
  }, [tabs]);

  // Snippets go into the terminal you are in (not a file or diff tab).
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const target = activeTab && activeTab.kind !== 'file' && activeTab.kind !== 'diff' ? activeTab : undefined;
  const targetProject = target?.projectId ? projects.find((p) => p.id === target.projectId) : undefined;
  const sq = snippetQuery(deferred);
  const cq = sq === undefined ? sessionQuery(deferred) : undefined;

  const items = useMemo((): Item[] => {
    if (sq !== undefined) {
      const sources: SnippetSource[] = [];
      if (targetProject?.snippets) {
        sources.push({ project: targetProject.name, snippets: targetProject.snippets });
      }
      sources.push({ snippets: globalSnippets });
      const found: Item[] = matchSnippets(sq, sources).map((m) => ({ kind: 'snippet', ...m }));
      const edits: Item[] = [{ kind: 'edit', projectId: null, label: 'Edit snippets for all projects…' }];
      if (targetProject) {
        edits.push({ kind: 'edit', projectId: targetProject.id, label: `Edit snippets of ${targetProject.name}…` });
      }
      return [...found, ...edits];
    }
    if (cq !== undefined) {
      void sessionsRead; // re-run when a list arrives
      const all = projects.map((project) => ({ project, sessions: sessionCache.get(project.id) ?? [] }));
      return matchAllSessions(cq, all, MAX_SESSIONS).map((m): Item => ({ kind: 'session', ...m }));
    }
    void refreshed; // re-run when a file list arrives
    const q = normalizeQuery(deferred);
    const byId = new Map(projects.map((p) => [p.id, p]));
    // Terminals in sidebar order: projects first (in their order), then ungrouped ones.
    const terminals = [...projects.map((p) => p.id), null]
      .flatMap((id) => tabsOf(tabs, id))
      .filter((t) => t.kind !== 'file' && t.kind !== 'diff');
    const tabItems: Ranked[] = [];
    for (const tab of terminals) {
      const project = tab.projectId ? byId.get(tab.projectId) : undefined;
      const match = fuzzyMatch(q, tab.title) ?? (project ? fuzzyMatch(q, project.name) : undefined);
      if (match) {
        // Highlight only what matched the title.
        const inTitle = fuzzyMatch(q, tab.title) !== undefined;
        tabItems.push({ kind: 'tab', tab, project, match: inTitle ? match : { score: match.score - 5, indices: [] } });
      }
    }
    const projectItems: Ranked[] = [];
    for (const project of projects) {
      const match = fuzzyMatch(q, project.name);
      if (match) {
        projectItems.push({ kind: 'project', project, match });
      }
    }
    if (q.length === 0) {
      // Nothing typed: every terminal, then every project.
      return [...tabItems, ...projectItems];
    }
    const fileItems: Ranked[] = [];
    for (const project of projects) {
      for (const rel of fileCache.get(project.id)?.files ?? []) {
        const m = matchFile(q, rel);
        if (m) {
          fileItems.push({ kind: 'file', project, rel, ...m });
        }
      }
    }
    return [...best(tabItems, MAX_TERMINALS), ...best(projectItems, MAX_PROJECTS), ...best(fileItems, MAX_FILES)];
  }, [deferred, sq, cq, tabs, projects, refreshed, sessionsRead, targetProject, globalSnippets]);

  const current = Math.min(selected, Math.max(0, items.length - 1));

  useEffect(() => {
    listRef.current?.querySelector('.quick-open-item.selected')?.scrollIntoView({ block: 'nearest' });
  }, [current, items]);

  const pick = (item: Item | undefined): void => {
    if (!item) {
      return;
    }
    if (item.kind === 'snippet' && !target) {
      // Nowhere to paste: the footer says why.
      return;
    }
    if (item.kind === 'session' && !openIn.has(item.session.id) && !item.session.cwdExists) {
      // Its folder is gone: the footer says why.
      return;
    }
    onClose();
    if (item.kind === 'snippet') {
      onPasteSnippet(item.snippet);
    } else if (item.kind === 'session') {
      const tabId = openIn.get(item.session.id);
      if (tabId) {
        onActivateTab(tabId);
      } else {
        onResumeSession(item.project.id, item.session);
      }
    } else if (item.kind === 'edit') {
      onEditSnippets(item.projectId);
    } else if (item.kind === 'tab') {
      onActivateTab(item.tab.id);
    } else if (item.kind === 'project') {
      onSelectProject(item.project.id);
    } else if (item.kind === 'file') {
      onOpenFile(item.project.id, `${item.project.path.replace(/[\\/]+$/, '')}\\${item.rel}`);
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    const move = (d: number): void => {
      e.preventDefault();
      if (items.length > 0) {
        setSelected((current + d + items.length) % items.length);
      }
    };
    if (e.key === 'ArrowDown' || (e.ctrlKey && shortcutKey(e) === 'n')) {
      move(1);
    } else if (e.key === 'ArrowUp') {
      move(-1);
    } else if (e.key === 'PageDown') {
      move(Math.min(10, items.length - 1 - current) || 1);
    } else if (e.key === 'PageUp') {
      move(-Math.min(10, current) || -1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(items[current]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const multiProject = projects.length > 1;
  const truncated = projects.filter((p) => fileCache.get(p.id)?.truncated).map((p) => p.name);
  const typed = normalizeQuery(deferred).length > 0;

  return (
    <div className="modal-backdrop quick-open-backdrop" onMouseDown={onClose}>
      <div className="quick-open" role="dialog" aria-label="Quick Open" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="quick-open-input"
          autoFocus
          spellCheck={false}
          placeholder="Go to a terminal, project or file… (type > for snippets, @ for Claude sessions)"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={onKeyDown}
          aria-controls="quick-open-list"
          aria-activedescendant={items.length > 0 ? `quick-open-${current}` : undefined}
        />
        <div className="quick-open-list" id="quick-open-list" role="listbox" ref={listRef}>
          {items.map((item, i) => {
            const header = i === 0 || items[i - 1].kind !== item.kind ? SECTION[item.kind] : undefined;
            const className = `quick-open-item${i === current ? ' selected' : ''}`;
            const common = {
              id: `quick-open-${i}`,
              role: 'option',
              'aria-selected': i === current,
              className,
              onMouseMove: () => i !== current && setSelected(i),
              onClick: () => pick(item),
            } as const;
            let row;
            if (item.kind === 'tab') {
              row = (
                <div {...common} key={`t:${item.tab.id}`}>
                  <span className="quick-open-icon">{item.tab.startupCommand === 'claude' ? '✳' : '›'}</span>
                  <span className="quick-open-label">
                    <Highlight text={item.tab.title} indices={item.match.indices} />
                  </span>
                  <span className="quick-open-detail">
                    {item.project?.name ?? 'Ungrouped'}
                    {item.tab.id === activeTabId ? ' · current' : ''}
                  </span>
                </div>
              );
            } else if (item.kind === 'project') {
              const color = projectColor(item.project, peacock);
              row = (
                <div {...common} key={`p:${item.project.id}`}>
                  <span className="quick-open-icon quick-open-dot" style={color ? { background: color } : undefined} />
                  <span className="quick-open-label">
                    <Highlight text={item.project.name} indices={item.match.indices} />
                  </span>
                  <span className="quick-open-detail">{item.project.path}</span>
                </div>
              );
            } else if (item.kind === 'snippet') {
              row = (
                <div {...common} key={`s:${item.snippet.id}`} title={item.snippet.text}>
                  <span className="quick-open-icon" title={item.snippet.run ? 'Pastes and presses Enter' : 'Pastes (not run)'}>
                    {item.snippet.run ? '⏎' : '›'}
                  </span>
                  <span className="quick-open-label">
                    <Highlight text={item.snippet.name} indices={item.match.indices} />
                  </span>
                  <span className="quick-open-detail">
                    {snippetPreview(item.snippet.text, 60)}
                    {item.project ? ` · ${item.project}` : ''}
                  </span>
                </div>
              );
            } else if (item.kind === 'session') {
              const s = item.session;
              const tabId = openIn.get(s.id);
              const gone = !tabId && !s.cwdExists;
              const folder = sessionFolder(s.cwd, item.project.path);
              const detail = [
                item.project.name + (folder ? `\\${folder}` : ''),
                sessionAge(s.modified, now),
                s.branch,
                sessionSource(s.entrypoint),
                tabId ? 'open in a terminal' : gone ? 'folder gone' : '',
              ].filter(Boolean);
              row = (
                <div
                  {...common}
                  className={`${className}${gone ? ' claude-session-gone' : ''}`}
                  aria-disabled={gone}
                  key={`c:${s.id}`}
                  title={`${s.title ?? UNTITLED}\n${s.cwd}\nSession ${s.id}`}
                >
                  <span className="quick-open-icon">{tabId ? '●' : '✳'}</span>
                  <span className={`quick-open-label${s.title ? '' : ' claude-session-untitled'}`}>
                    <Highlight text={s.title ?? UNTITLED} indices={item.match.indices} />
                  </span>
                  <span className="quick-open-detail">{detail.join(' · ')}</span>
                </div>
              );
            } else if (item.kind === 'edit') {
              row = (
                <div {...common} key={`e:${item.projectId ?? ''}`}>
                  <span className="quick-open-icon">✎</span>
                  <span className="quick-open-label">{item.label}</span>
                </div>
              );
            } else {
              const name = item.rel.slice(item.nameAt);
              const dir = item.rel.slice(0, Math.max(0, item.nameAt - 1));
              row = (
                <div {...common} key={`f:${item.project.id}:${item.rel}`}>
                  <span className="quick-open-icon">
                    <FileIcon name={basename(name)} />
                  </span>
                  <span className="quick-open-label">
                    <Highlight text={name} indices={item.match.indices} offset={item.nameAt} />
                  </span>
                  <span className="quick-open-detail">
                    <Highlight text={dir} indices={item.match.indices} />
                    {multiProject ? `${dir ? ' · ' : ''}${item.project.name}` : ''}
                  </span>
                </div>
              );
            }
            return (
              <Fragment key={`${item.kind}:${i}`}>
                {header && <div className="quick-open-section">{header}</div>}
                {row}
              </Fragment>
            );
          })}
          {items.length === 0 && cq === undefined && sq === undefined && (
            <div className="quick-open-empty">{loading > 0 ? 'Loading files…' : 'No matching terminal, project or file.'}</div>
          )}
          {items.length === 0 && cq !== undefined && (
            <div className="quick-open-empty">
              {sessionsLoading > 0 ? 'Loading Claude sessions…' : cq.trim() ? 'No matching Claude session.' : 'No Claude sessions in these projects yet.'}
            </div>
          )}
          {sq !== undefined && !items.some((i) => i.kind === 'snippet') && (
            <div className="quick-open-empty">
              {globalSnippets.length > 0 || targetProject?.snippets ? 'No matching snippet.' : 'No snippets yet.'}
            </div>
          )}
        </div>
        <div className="quick-open-footer">
          {sq !== undefined ? (
            target ? (
              `Pasted into “${target.title}”, not run; snippets marked ⏎ also press Enter.`
            ) : (
              'Switch to a terminal first: snippets are pasted into the terminal you are in.'
            )
          ) : cq !== undefined ? (
            (() => {
              const it = items[current];
              if (it?.kind === 'session' && openIn.has(it.session.id)) {
                return 'Already running in a terminal: Enter goes there.';
              }
              if (it?.kind === 'session' && !it.session.cwdExists) {
                return `Its folder no longer exists (${it.session.cwd}), so it cannot be resumed.`;
              }
              return (
                <>
                  <kbd>Enter</kbd> resumes it in a new terminal (<code>claude --resume</code>) · filter by title, branch, folder or project
                </>
              );
            })()
          ) : typed ? (
            truncated.length > 0 ? (
              `Only the first 20,000 files of ${truncated.join(', ')} are searched.`
            ) : loading > 0 ? (
              'Loading files…'
            ) : (
              'Files are matched by name and folder; git-ignored files are left out.'
            )
          ) : (
            <>
              Type to search files too · <kbd>↑</kbd> <kbd>↓</kbd> move · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close
            </>
          )}
        </div>
      </div>
    </div>
  );
}
