import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Project } from '../../shared/types';
import { fuzzyMatch, normalizeQuery } from '../lib/fuzzy';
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
}

/** project id -> its files (relative), kept between openings so the list shows at once. */
const fileCache = new Map<string, { files: string[]; truncated: boolean }>();

const MAX_TERMINALS = 8;
const MAX_PROJECTS = 5;
const MAX_FILES = 50;

type Item =
  | { kind: 'tab'; tab: Tab; project?: Project; match: FuzzyMatch }
  | { kind: 'project'; project: Project; match: FuzzyMatch }
  | { kind: 'file'; project: Project; rel: string; match: FuzzyMatch; /** where the file name starts in `rel` */ nameAt: number };

const SECTION: Record<Item['kind'], string> = { tab: 'Terminals', project: 'Projects', file: 'Files' };

/** `text` with the matched characters highlighted; `offset` shifts the match positions. */
function Highlight({ text, indices, offset = 0 }: { text: string; indices: number[]; offset?: number }) {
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
 * content search); git-ignored files are left out.
 */
export function QuickOpen({ onClose, onActivateTab, onSelectProject, onOpenFile }: Props) {
  const tabs = useWorkspace((s) => s.tabs);
  const projects = useWorkspace((s) => s.projects);
  const peacock = useWorkspace((s) => s.peacock);
  const activeTabId = useWorkspace((s) => s.activeTabId);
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

  const items = useMemo((): Item[] => {
    void refreshed; // re-run when a file list arrives
    const q = normalizeQuery(deferred);
    const byId = new Map(projects.map((p) => [p.id, p]));
    // Terminals in sidebar order: projects first (in their order), then ungrouped ones.
    const terminals = [...projects.map((p) => p.id), null]
      .flatMap((id) => tabsOf(tabs, id))
      .filter((t) => t.kind !== 'file' && t.kind !== 'diff');
    const tabItems: Item[] = [];
    for (const tab of terminals) {
      const project = tab.projectId ? byId.get(tab.projectId) : undefined;
      const match = fuzzyMatch(q, tab.title) ?? (project ? fuzzyMatch(q, project.name) : undefined);
      if (match) {
        // Highlight only what matched the title.
        const inTitle = fuzzyMatch(q, tab.title) !== undefined;
        tabItems.push({ kind: 'tab', tab, project, match: inTitle ? match : { score: match.score - 5, indices: [] } });
      }
    }
    const projectItems: Item[] = [];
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
    const fileItems: Item[] = [];
    for (const project of projects) {
      for (const rel of fileCache.get(project.id)?.files ?? []) {
        const m = matchFile(q, rel);
        if (m) {
          fileItems.push({ kind: 'file', project, rel, ...m });
        }
      }
    }
    return [...best(tabItems, MAX_TERMINALS), ...best(projectItems, MAX_PROJECTS), ...best(fileItems, MAX_FILES)];
  }, [deferred, tabs, projects, refreshed]);

  const current = Math.min(selected, Math.max(0, items.length - 1));

  useEffect(() => {
    listRef.current?.querySelector('.quick-open-item.selected')?.scrollIntoView({ block: 'nearest' });
  }, [current, items]);

  const pick = (item: Item | undefined): void => {
    if (!item) {
      return;
    }
    onClose();
    if (item.kind === 'tab') {
      onActivateTab(item.tab.id);
    } else if (item.kind === 'project') {
      onSelectProject(item.project.id);
    } else {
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
          placeholder="Go to a terminal, project or file…"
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
          {items.length === 0 && (
            <div className="quick-open-empty">{loading > 0 ? 'Loading files…' : 'No matching terminal, project or file.'}</div>
          )}
        </div>
        <div className="quick-open-footer">
          {typed ? (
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
