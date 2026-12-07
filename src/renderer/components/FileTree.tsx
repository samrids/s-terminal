import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { DirEntry } from '../../shared/types';
import { basename, dirname, watchDir } from '../lib/fs-watch';
import { DRAG_PATH } from '../lib/path-drop';
import { useClaudeFileMarks } from '../store/claude-edits-store';
import { useWorkspace } from '../store/workspace-store';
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

/** What the tree is asking a name for: a new file/folder in `dir`, or a new name for `path`. */
type Edit = { kind: 'newFile' | 'newFolder'; dir: string } | { kind: 'rename'; path: string; isDir: boolean };

interface EditApi {
  edit: Edit | undefined;
  /** Returns an error message, or undefined when done. */
  submit(name: string): Promise<string | undefined>;
  cancel(): void;
}

const EditContext = createContext<EditApi>({ edit: undefined, submit: () => Promise.resolve(undefined), cancel: () => undefined });

const sameKey = (a: string, b: string): boolean => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/**
 * Inline box for a file/folder name (like VS Code's explorer): Enter commits, Escape cancels,
 * leaving it commits a changed name. A file's name is selected without its extension.
 */
function NameInput({ initial, isFile }: { initial: string; isFile: boolean }) {
  const { submit, cancel } = useContext(EditContext);
  const ref = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | undefined>();
  const busy = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    el.focus();
    const dot = isFile ? initial.lastIndexOf('.') : -1;
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, isFile]);

  const commit = async (fromBlur: boolean): Promise<void> => {
    if (busy.current) {
      return;
    }
    const name = value.trim();
    if (!name || name === initial) {
      cancel();
      return;
    }
    busy.current = true;
    const err = await submit(name);
    busy.current = false;
    if (err) {
      if (fromBlur) {
        cancel();
        void window.nterm.dialog.alert(err);
      } else {
        setError(err);
      }
    }
  };

  return (
    <span className="tree-input-wrap">
      <input
        ref={ref}
        className={`tab-rename tree-input${error ? ' invalid' : ''}`}
        value={value}
        spellCheck={false}
        onChange={(e) => {
          setValue(e.target.value);
          setError(undefined);
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            void commit(false);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={() => void commit(true)}
      />
      {error && <span className="tree-input-error">{error}</span>}
    </span>
  );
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
  const { edit } = useContext(EditContext);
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
  // A new file/folder being named in this folder: an input row on top, like VS Code.
  const creating = edit && edit.kind !== 'rename' && sameKey(edit.dir, dir) ? edit : undefined;
  const newRow = creating && (
    <div className="tree-row editing" style={indent}>
      <span className="tree-twisty" />
      {creating.kind === 'newFolder' ? <FolderIcon name="" open={false} /> : <FileIcon name="" />}
      <NameInput initial="" isFile={creating.kind === 'newFile'} />
    </div>
  );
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
      newRow ?? (
        <div className="tree-row tree-note" style={indent}>
          Empty
        </div>
      )
    );
  }
  return (
    <>
      {newRow}
      {entries.map((e) => {
        const renaming = edit?.kind === 'rename' && sameKey(edit.path, e.path);
        const open = e.kind === 'dir' && expanded.has(e.path.toLowerCase());
        const active = e.kind === 'file' && e.path.toLowerCase() === activeKey;
        const mark = e.kind === 'file' ? marks.get(e.path.toLowerCase()) : dirMark(marks, e.path);
        return (
          <div key={e.path}>
            <div
              className={`tree-row ${e.kind}${active ? ' active' : ''}${e.name.startsWith('.') ? ' dotfile' : ''}${renaming ? ' editing' : ''}`}
              style={indent}
              title={e.path}
              draggable={!renaming}
              onDragStart={(ev) => {
                // Drop onto a terminal to type the path there.
                ev.dataTransfer.setData(DRAG_PATH, e.path);
                ev.dataTransfer.setData('text/plain', e.path);
                ev.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => {
                if (!renaming) {
                  if (e.kind === 'dir') {
                    toggle(e.path);
                  } else {
                    onOpenFile(e.path);
                  }
                }
              }}
              onContextMenu={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                onMenu(e, ev.clientX, ev.clientY);
              }}
            >
              <span className="tree-twisty">{e.kind === 'dir' ? (open ? '▾' : '▸') : ''}</span>
              {e.kind === 'dir' ? <FolderIcon name={e.name} open={open} /> : <FileIcon name={e.name} />}
              {renaming ? <NameInput initial={e.name} isFile={e.kind === 'file'} /> : <span className="tree-name">{e.name}</span>}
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

/** Lowercased `path` is `root` or inside it. */
function isUnder(path: string, root: string): boolean {
  const p = path.toLowerCase();
  const r = root.replace(/[\\/]+$/, '').toLowerCase();
  return p === r || p.startsWith(`${r}\\`);
}

/** Working tree of a project folder, shown in the sidebar under the project's terminals. */
export function FileTree({ root, activeFilePath, onOpenFile }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  /** entry undefined = the empty area below the tree (the project folder itself). */
  const [menu, setMenu] = useState<{ entry: DirEntry | undefined; x: number; y: number } | undefined>();
  const [edit, setEdit] = useState<Edit | undefined>();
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

  const expand = (dir: string): void => {
    if (!sameKey(dir, root)) {
      setExpanded((prev) => new Set(prev).add(dir.toLowerCase()));
    }
  };

  const startCreate = (kind: 'newFile' | 'newFolder', dir: string): void => {
    expand(dir);
    setEdit({ kind, dir });
  };

  /** Open file tabs at or under `path`. */
  const openTabsUnder = (path: string) =>
    useWorkspace.getState().tabs.filter((t) => t.kind === 'file' && t.filePath && isUnder(t.filePath, path));

  const startRename = (entry: DirEntry): void => {
    const dirty = openTabsUnder(entry.path).filter((t) => t.dirty);
    if (dirty.length > 0) {
      void window.nterm.dialog.alert(
        `Save or close ${dirty.map((t) => basename(t.filePath ?? '')).join(', ')} first: it has unsaved changes.`,
        { title: 'Rename' },
      );
      return;
    }
    setEdit({ kind: 'rename', path: entry.path, isDir: entry.kind === 'dir' });
  };

  const remove = async (entry: DirEntry): Promise<void> => {
    const tabs = openTabsUnder(entry.path);
    const dirty = tabs.filter((t) => t.dirty);
    const what = entry.kind === 'dir' ? `the folder "${entry.name}" and everything in it` : `"${entry.name}"`;
    const warn = dirty.length > 0 ? `\n\nUnsaved changes in ${dirty.map((t) => basename(t.filePath ?? '')).join(', ')} will be lost.` : '';
    const ok = await window.nterm.dialog.confirm(
      `Delete ${what}?\n\nIt goes to the Recycle Bin, so you can restore it from there.${warn}`,
      { title: 'Delete', okLabel: 'Delete', warning: true },
    );
    if (!ok) {
      return;
    }
    try {
      await window.nterm.fs.delete(entry.path);
    } catch (e) {
      void window.nterm.dialog.alert(`Could not delete "${entry.name}": ${String(e)}`, { title: 'Delete' });
      return;
    }
    const ws = useWorkspace.getState();
    for (const t of tabs) {
      ws.closeTab(t.id);
    }
  };

  const submit = useCallback(
    async (name: string): Promise<string | undefined> => {
      if (!edit) {
        return undefined;
      }
      try {
        if (edit.kind === 'rename') {
          const to = await window.nterm.fs.rename(edit.path, name);
          useWorkspace.getState().moveFilePath(edit.path, to);
          if (edit.isDir) {
            // Keep the folder (and its open subfolders) expanded under the new name.
            setExpanded((prev) => {
              const from = edit.path.toLowerCase();
              const next = new Set<string>();
              for (const k of prev) {
                next.add(isUnder(k, from) ? to.toLowerCase() + k.slice(from.length) : k);
              }
              return next;
            });
          }
        } else {
          const created = await window.nterm.fs.create(edit.dir, name, edit.kind === 'newFolder');
          if (edit.kind === 'newFile') {
            onOpenFile(created);
          } else {
            setExpanded((prev) => new Set(prev).add(created.toLowerCase()));
          }
        }
      } catch (e) {
        return String(e);
      }
      setEdit(undefined);
      return undefined;
    },
    [edit, onOpenFile],
  );
  const cancel = useCallback(() => setEdit(undefined), []);

  const entry = menu?.entry;
  /** Where "New file / New folder" create: inside a folder, next to a file, or at the project root. */
  const targetDir = !entry ? root : entry.kind === 'dir' ? entry.path : dirname(entry.path);

  return (
    <EditContext.Provider value={{ edit, submit, cancel }}>
      <div
        className="file-tree"
        onContextMenu={(ev) => {
          // Entries stop the event themselves; this is the empty space around them.
          ev.preventDefault();
          setMenu({ entry: undefined, x: ev.clientX, y: ev.clientY });
        }}
      >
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
              ...(entry?.kind === 'file' ? [{ label: 'Open', onSelect: () => onOpenFile(entry.path) }] : []),
              { label: 'New file…', separatorBefore: true, onSelect: () => startCreate('newFile', targetDir) },
              { label: 'New folder…', onSelect: () => startCreate('newFolder', targetDir) },
              ...(entry
                ? [
                    { label: 'Rename…', separatorBefore: true, onSelect: () => startRename(entry) },
                    { label: 'Delete', onSelect: () => void remove(entry) },
                    {
                      label: 'Copy relative path',
                      separatorBefore: true,
                      onSelect: () => void window.nterm.clipboard.writeText(relativeTo(root, entry.path)),
                    },
                    { label: 'Copy path', onSelect: () => void window.nterm.clipboard.writeText(entry.path) },
                  ]
                : []),
              {
                label: 'Reveal in File Explorer',
                separatorBefore: true,
                onSelect: () => void window.nterm.shell.reveal(entry?.path ?? root).catch(() => undefined),
              },
            ]}
          />
        )}
      </div>
    </EditContext.Provider>
  );
}
