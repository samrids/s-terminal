import { useCallback, useEffect, useState } from 'react';
import type { DirEntry } from '../../shared/types';
import { watchDir } from '../lib/fs-watch';
import { DRAG_PATH } from '../lib/path-drop';
import { useClaudeFileMarks } from '../store/claude-edits-store';
import { ContextMenu } from './ContextMenu';
import { FileIcon, FolderIcon } from './FileIcon';

interface Props {
  root: string;
  activeFilePath: string | undefined;
  onOpenFile(path: string): void;
}

interface DirProps {
  dir: string;
  depth: number;
  expanded: Set<string>;
  toggle(path: string): void;
  activeKey: string | undefined;
  /** Files Claude is editing / has edited (lowercased path). */
  marks: Map<string, 'editing' | 'edited'>;
  onOpenFile(path: string): void;
  onMenu(entry: DirEntry, x: number, y: number): void;
}

/** A folder shows a dot when Claude edited something inside it. */
function dirMark(marks: Map<string, 'editing' | 'edited'>, dir: string): 'editing' | 'edited' | undefined {
  const prefix = `${dir.toLowerCase().replace(/[\\/]+$/, '')}\\`;
  let found: 'editing' | 'edited' | undefined;
  for (const [p, m] of marks) {
    if (p.startsWith(prefix)) {
      if (m === 'editing') {
        return m;
      }
      found = m;
    }
  }
  return found;
}

/** One folder's entries. Loaded when shown and re-listed whenever the folder changes on disk. */
function DirChildren({ dir, depth, expanded, toggle, activeKey, marks, onOpenFile, onMenu }: DirProps) {
  const [entries, setEntries] = useState<DirEntry[] | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    let alive = true;
    const load = (): void => {
      window.nterm.fs
        .listDir(dir)
        .then((e) => {
          if (alive) {
            setEntries(e);
            setError(undefined);
          }
        })
        .catch((e: unknown) => {
          if (alive) {
            setError(String(e));
          }
        });
    };
    load();
    const unwatch = watchDir(dir, () => load());
    return () => {
      alive = false;
      unwatch();
    };
  }, [dir]);

  const indent = { paddingLeft: 22 + depth * 12 };
  if (error) {
    return (
      <div className="tree-row tree-note" style={indent}>
        Cannot read folder
      </div>
    );
  }
  if (!entries) {
    return (
      <div className="tree-row tree-note" style={indent}>
        Loading…
      </div>
    );
  }
  if (entries.length === 0) {
    return (
      <div className="tree-row tree-note" style={indent}>
        Empty
      </div>
    );
  }
  return (
    <>
      {entries.map((e) => {
        const open = e.kind === 'dir' && expanded.has(e.path.toLowerCase());
        const active = e.kind === 'file' && e.path.toLowerCase() === activeKey;
        const mark = e.kind === 'file' ? marks.get(e.path.toLowerCase()) : dirMark(marks, e.path);
        return (
          <div key={e.path}>
            <div
              className={`tree-row ${e.kind}${active ? ' active' : ''}${e.name.startsWith('.') ? ' dotfile' : ''}`}
              style={indent}
              title={e.path}
              draggable
              onDragStart={(ev) => {
                // Drop onto a terminal to type the path there.
                ev.dataTransfer.setData(DRAG_PATH, e.path);
                ev.dataTransfer.setData('text/plain', e.path);
                ev.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => (e.kind === 'dir' ? toggle(e.path) : onOpenFile(e.path))}
              onContextMenu={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                onMenu(e, ev.clientX, ev.clientY);
              }}
            >
              <span className="tree-twisty">{e.kind === 'dir' ? (open ? '▾' : '▸') : ''}</span>
              {e.kind === 'dir' ? <FolderIcon name={e.name} open={open} /> : <FileIcon name={e.name} />}
              <span className="tree-name">{e.name}</span>
              {mark && (
                <span
                  className={`tree-claude ${mark}`}
                  title={mark === 'editing' ? 'Claude is editing this' : 'Changed by Claude'}
                />
              )}
            </div>
            {open && (
              <DirChildren
                dir={e.path}
                depth={depth + 1}
                expanded={expanded}
                toggle={toggle}
                activeKey={activeKey}
                marks={marks}
                onOpenFile={onOpenFile}
                onMenu={onMenu}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

/** Path relative to the project root, with Windows separators (like VS Code's "Copy Relative Path"). */
export function relativeTo(root: string, full: string): string {
  const r = root.replace(/[\\/]+$/, '');
  const rel = full.toLowerCase().startsWith(r.toLowerCase()) ? full.slice(r.length).replace(/^[\\/]+/, '') : full;
  return rel.replace(/\//g, '\\');
}

/** Working tree of a project folder, shown in the sidebar under the project's terminals. */
export function FileTree({ root, activeFilePath, onOpenFile }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<{ entry: DirEntry; x: number; y: number } | undefined>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const onMenu = useCallback((entry: DirEntry, x: number, y: number) => setMenu({ entry, x, y }), []);
  const marks = useClaudeFileMarks();
  const toggle = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      const k = path.toLowerCase();
      if (next.has(k)) {
        next.delete(k);
      } else {
        next.add(k);
      }
      return next;
    });
  }, []);

  return (
    <div className="file-tree">
      <DirChildren
        dir={root}
        depth={0}
        expanded={expanded}
        toggle={toggle}
        activeKey={activeFilePath?.toLowerCase()}
        marks={marks}
        onOpenFile={onOpenFile}
        onMenu={onMenu}
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
          items={[
            ...(menu.entry.kind === 'file' ? [{ label: 'Open', onSelect: () => onOpenFile(menu.entry.path) }] : []),
            {
              label: 'Copy relative path',
              onSelect: () => void window.nterm.clipboard.writeText(relativeTo(root, menu.entry.path)),
            },
            {
              label: 'Copy path',
              onSelect: () => void window.nterm.clipboard.writeText(menu.entry.path),
            },
            {
              label: 'Reveal in File Explorer',
              onSelect: () => void window.nterm.shell.reveal(menu.entry.path).catch(() => undefined),
            },
          ]}
        />
      )}
    </div>
  );
}
