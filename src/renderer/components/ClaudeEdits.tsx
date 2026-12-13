import { useState } from 'react';
import { basename } from '../lib/fs-watch';
import { useClaudeEdits } from '../store/claude-edits-store';
import { FileIcon } from './FileIcon';
import { relativeTo } from './FileTree';

interface Props {
  tabId: string;
  /** Project root (paths are shown relative to it), if the terminal is in a project. */
  root: string | undefined;
  onOpenDiff(tabId: string, path: string, label: string): void;
  /** Open every changed file's diff in one tab. */
  onReview(tabId: string): void;
}

function label(root: string | undefined, path: string): string {
  if (!root) {
    return path;
  }
  const rel = relativeTo(root, path);
  return rel === path ? path : rel;
}

/**
 * Under a terminal in the sidebar: the file Claude is editing right now, and the files it has
 * edited in this terminal (click = what changed since Claude's first edit of it).
 */
export function ClaudeEdits({ tabId, root, onOpenDiff, onReview }: Props) {
  const edits = useClaudeEdits((s) => s.byTab[tabId]);
  const clear = useClaudeEdits((s) => s.clear);
  const [open, setOpen] = useState(true);
  if (!edits || (edits.editing.length === 0 && edits.files.length === 0)) {
    return null;
  }
  const editing = new Set(edits.editing.map((p) => p.toLowerCase()));
  // Files being edited for the first time are not in `files` yet: list them first.
  const pending = edits.editing.filter((p) => !edits.files.some((f) => f.path.toLowerCase() === p.toLowerCase()));
  return (
    <div className="claude-edits">
      <div className="claude-edits-header" onClick={() => setOpen((o) => !o)} title="Files Claude edited in this terminal">
        <span className="claude-edits-chevron">{open ? '▾' : '▸'}</span>
        <span className="claude-edits-title">
          {edits.editing.length > 0 ? (
            <>
              <span className="claude-pulse" /> Editing {basename(edits.editing[edits.editing.length - 1])}
            </>
          ) : (
            `Claude changed ${edits.files.length} file${edits.files.length === 1 ? '' : 's'}`
          )}
        </span>
        {edits.files.length > 0 && (
          <button
            className="claude-edits-review"
            title="Review every file Claude changed, one diff after another, in one tab"
            onClick={(e) => {
              e.stopPropagation();
              onReview(tabId);
            }}
          >
            Review
          </button>
        )}
        <button
          className="icon-btn claude-edits-clear"
          title="Clear this list (changes on disk stay)"
          onClick={(e) => {
            e.stopPropagation();
            clear(tabId);
          }}
        >
          ×
        </button>
      </div>
      {open &&
        [...pending.map((p) => ({ path: p, count: 0 })), ...edits.files].map((f) => {
          const isEditing = editing.has(f.path.toLowerCase());
          const text = label(root, f.path);
          return (
            <div
              key={f.path}
              className={`claude-edit-row${isEditing ? ' editing' : ''}`}
              title={`${f.path}\n${isEditing ? 'Claude is editing this file (or asking permission)' : `${f.count} edit(s)`} — click to see what changed`}
              onClick={() => onOpenDiff(tabId, f.path, text)}
            >
              <FileIcon name={basename(f.path)} />
              <span className="claude-edit-name">{basename(f.path)}</span>
              <span className="claude-edit-dir">{text.includes('\\') ? text.slice(0, text.lastIndexOf('\\')) : ''}</span>
              {isEditing ? <span className="claude-pulse" /> : f.count > 1 && <span className="claude-edit-count">{f.count}</span>}
            </div>
          );
        })}
    </div>
  );
}
