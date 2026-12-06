import { useState } from 'react';
import type { Project } from '../../shared/types';
import { colorStyle } from '../lib/color-style';
import { KEYS } from '../lib/shortcuts';
import { effectiveColor } from '../store/workspace-store';
import type { Tab } from '../store/workspace-store';
import { EditableTitle } from './EditableTitle';
import { FileIcon } from './FileIcon';
import { basename } from '../lib/fs-watch';
import { useClaudeEdits } from '../store/claude-edits-store';
import { useClaudeStatus } from '../store/claude-status-store';
import type { TermProgress } from '../lib/osc-progress';
import { ClaudeStatusIcon } from './ClaudeStatusIcon';
import { ClaudeContextBadge } from './ClaudeContextBadge';
import { useClaudeContext } from '../store/claude-context-store';

/** Drag data of a tab being reordered (not a path: terminals ignore it). */
const DRAG_TAB = 'application/x-nterm-tab';

/** Where a dragged tab would land: before tab `id`, or at the end (id undefined). */
interface DropSpot {
  id: string | undefined;
  after: boolean;
}

interface Props {
  /** Tabs of the active project (or of Ungrouped). */
  tabs: Tab[];
  projects: Project[];
  peacock: Record<string, string>;
  activeId: string | undefined;
  /** OSC 9;4 progress per terminal tab. */
  progress: Record<string, TermProgress>;
  /** Right-click: open the color picker for a tab. */
  onColorMenu(id: string, x: number, y: number): void;
  onActivate(id: string): void;
  onClose(id: string): void;
  /** Drag to reorder: move `id` right before `beforeId` (undefined = to the end). */
  onMove(id: string, beforeId?: string): void;
  onRename(id: string, title: string): void;
  onNew(): void;
  onOpenClaude(): void;
}

export function TabBar(props: Props) {
  const { tabs, projects, peacock, activeId, progress, onColorMenu, onActivate, onClose, onMove, onRename, onNew, onOpenClaude } =
    props;
  const [editingId, setEditingId] = useState<string | undefined>();
  const [dragId, setDragId] = useState<string | undefined>();
  const [drop, setDrop] = useState<DropSpot | undefined>();

  const endDrag = (): void => {
    setDragId(undefined);
    setDrop(undefined);
  };
  /** Drop where the marker is: before a tab, after it (= before the next one), or at the end. */
  const commitDrop = (): void => {
    if (dragId && drop) {
      const at = drop.id ? tabs.findIndex((t) => t.id === drop.id) : -1;
      const before = at === -1 ? undefined : drop.after ? tabs[at + 1]?.id : drop.id;
      if (before !== dragId) {
        onMove(dragId, before);
      }
    }
    endDrag();
  };
  const claudeEdits = useClaudeEdits((s) => s.byTab);
  const claudeStatus = useClaudeStatus((s) => s.byTab);
  const claudeContext = useClaudeContext((s) => s.byTab);

  return (
    <div
      className="tab-bar"
      role="tablist"
      onDragOver={(e) => {
        // Past the last tab: move to the end.
        if (dragId && e.target === e.currentTarget) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDrop({ id: undefined, after: true });
        }
      }}
      onDrop={(e) => {
        if (dragId) {
          e.preventDefault();
          commitDrop();
        }
      }}
    >
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        const color = effectiveColor(tab, projects, peacock);
        // The file Claude is editing in this terminal right now (like Copilot's edit indicator).
        const claudeFile = claudeEdits[tab.id]?.editing.at(-1);
        const status = claudeStatus[tab.id];
        const bar = progress[tab.id];
        const marker = dragId && dragId !== tab.id && drop?.id === tab.id ? (drop.after ? ' drop-after' : ' drop-before') : '';
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            className={`tab${active ? ' active' : ''}${color ? ' colored' : ''}${tab.kind === 'file' ? ' file' : ''}${tab.dirty ? ' dirty' : ''}${status?.state === 'waiting' ? ' attention' : ''}${tab.id === dragId ? ' dragging' : ''}${marker}`}
            style={colorStyle(color)}
            draggable={tab.id !== editingId}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TAB, tab.id);
              e.dataTransfer.effectAllowed = 'move';
              setDragId(tab.id);
            }}
            onDragEnd={endDrag}
            onDragOver={(e) => {
              if (!dragId) {
                return;
              }
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              const r = e.currentTarget.getBoundingClientRect();
              const after = e.clientX > r.left + r.width / 2;
              if (drop?.id !== tab.id || drop.after !== after) {
                setDrop({ id: tab.id, after });
              }
            }}
            onDrop={(e) => {
              if (dragId) {
                e.preventDefault();
                e.stopPropagation();
                commitDrop();
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              onColorMenu(tab.id, e.clientX, e.clientY);
            }}
            title={tab.kind === 'file' ? tab.filePath : `${tab.title}\n${tab.cwd || '~'}`}
            onMouseDown={(e) => {
              // Middle click closes, like browsers / VS Code.
              if (e.button === 1) {
                e.preventDefault();
                onClose(tab.id);
              }
            }}
            onClick={() => onActivate(tab.id)}
            onDoubleClick={() => {
              // File and diff tabs are named after their file.
              if (tab.kind !== 'file' && tab.kind !== 'diff') {
                setEditingId(tab.id);
              }
            }}
          >
            {(tab.kind === 'file' || tab.kind === 'diff') && tab.filePath && <FileIcon name={basename(tab.filePath)} />}
            <ClaudeStatusIcon status={status} />
            <EditableTitle
              className="tab-title"
              value={tab.title}
              editing={tab.id === editingId}
              onCommit={(v) => {
                setEditingId(undefined);
                onRename(tab.id, v);
                onActivate(tab.id);
              }}
              onCancel={() => {
                setEditingId(undefined);
                onActivate(tab.id);
              }}
            />
            {/* Only once it matters: tabs are narrow. */}
            <ClaudeContextBadge context={claudeContext[tab.id]} minPercent={50} />
            {claudeFile && (
              <span className="tab-claude-edit" title={`Claude is editing ${claudeFile}`}>
                <span className="claude-pulse" />
                {basename(claudeFile)}
              </span>
            )}
            <button
              className="tab-close"
              title={tab.dirty ? `Unsaved changes — close (${KEYS.closeTab})` : `Close (${KEYS.closeTab})`}
              aria-label={`Close ${tab.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
            >
              <span className="close-x">×</span>
              <span className="close-dot">●</span>
            </button>
            {bar && (
              <span className="tab-progress-track" title={bar.state === 'indeterminate' ? 'Working…' : `${bar.value}%`}>
                <span
                  className={`tab-progress ${bar.state}`}
                  style={bar.state === 'indeterminate' ? undefined : { width: `${Math.max(2, bar.value)}%` }}
                />
              </span>
            )}
          </div>
        );
      })}
      <button className="tab-new" title={`New terminal (${KEYS.newTerminal})`} aria-label="New terminal" onClick={onNew}>
        +
      </button>
      <button className="tab-claude" title={`Open Claude here (${KEYS.openClaude})`} onClick={onOpenClaude}>
        ✳ Claude
      </button>
    </div>
  );
}
