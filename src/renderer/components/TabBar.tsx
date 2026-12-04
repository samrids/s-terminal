import { useState } from 'react';
import type { Project } from '../../shared/types';
import { colorStyle } from '../lib/color-style';
import { effectiveColor } from '../store/workspace-store';
import type { Tab } from '../store/workspace-store';
import { EditableTitle } from './EditableTitle';
import { FileIcon } from './FileIcon';
import { basename } from '../lib/fs-watch';
import { useClaudeEdits } from '../store/claude-edits-store';

interface Props {
  /** Tabs of the active project (or of Ungrouped). */
  tabs: Tab[];
  projects: Project[];
  peacock: Record<string, string>;
  activeId: string | undefined;
  /** Right-click: open the color picker for a tab. */
  onColorMenu(id: string, x: number, y: number): void;
  onActivate(id: string): void;
  onClose(id: string): void;
  onRename(id: string, title: string): void;
  onNew(): void;
  onOpenClaude(): void;
}

export function TabBar({ tabs, projects, peacock, activeId, onColorMenu, onActivate, onClose, onRename, onNew, onOpenClaude }: Props) {
  const [editingId, setEditingId] = useState<string | undefined>();
  const claudeEdits = useClaudeEdits((s) => s.byTab);

  return (
    <div className="tab-bar" role="tablist">
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        const color = effectiveColor(tab, projects, peacock);
        // The file Claude is editing in this terminal right now (like Copilot's edit indicator).
        const claudeFile = claudeEdits[tab.id]?.editing.at(-1);
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            className={`tab${active ? ' active' : ''}${color ? ' colored' : ''}${tab.kind === 'file' ? ' file' : ''}${tab.dirty ? ' dirty' : ''}`}
            style={colorStyle(color)}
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
            {claudeFile && (
              <span className="tab-claude-edit" title={`Claude is editing ${claudeFile}`}>
                <span className="claude-pulse" />
                {basename(claudeFile)}
              </span>
            )}
            <button
              className="tab-close"
              title={tab.dirty ? 'Unsaved changes — close (Ctrl+W)' : 'Close (Ctrl+W)'}
              aria-label={`Close ${tab.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
            >
              <span className="close-x">×</span>
              <span className="close-dot">●</span>
            </button>
          </div>
        );
      })}
      <button className="tab-new" title="New terminal (Ctrl+T)" aria-label="New terminal" onClick={onNew}>
        +
      </button>
      <button className="tab-claude" title="Open Claude here (Ctrl+Shift+L)" onClick={onOpenClaude}>
        ✳ Claude
      </button>
    </div>
  );
}
