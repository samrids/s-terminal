import { Fragment, useState } from 'react';
import type { DragEvent } from 'react';
import type { Project, ProjectGroup } from '../../shared/types';
import { colorStyle } from '../lib/color-style';
import { useFadingScrollbar } from '../lib/use-fading-scrollbar';
import { describeSync, useGitSyncPolling, useProjectSync } from '../store/git-sync-store';
import { effectiveColor, projectColor, samePath, tabsOf } from '../store/workspace-store';
import type { Tab } from '../store/workspace-store';
import { ClaudeActivityLine } from './ClaudeActivityLine';
import { DevUrlsLine } from './DevUrlsLine';
import { ClaudeEdits } from './ClaudeEdits';
import { ClaudeStatusIcon } from './ClaudeStatusIcon';
import { ClaudeContextBadge } from './ClaudeContextBadge';
import { useClaudeContext } from '../store/claude-context-store';
import { summarize, useClaudeStatus } from '../store/claude-status-store';
import { ContextMenu } from './ContextMenu';
import type { MenuItem } from './ContextMenu';
import { EditableTitle } from './EditableTitle';
import { FileTree } from './FileTree';
import { GitPanel } from './GitPanel';

interface Props {
  groups: ProjectGroup[];
  projects: Project[];
  peacock: Record<string, string>;
  tabs: Tab[];
  activeTabId: string | undefined;
  activeProjectId: string | null;
  onAddProject(): void;
  onSelectProject(id: string | null): void;
  onToggleCollapsed(id: string): void;
  onRenameProject(id: string, name: string): void;
  onRemoveProject(id: string): void;
  /** Drag and drop: into `groupId` (null = no group), before `beforeId` or at the group's end. */
  onPlaceProject(id: string, groupId: string | null, beforeId?: string): void;
  /** Creates a group and returns its id (the sidebar then starts renaming it). */
  onAddGroup(): string;
  onRenameGroup(id: string, name: string): void;
  onRemoveGroup(id: string): void;
  onToggleGroupCollapsed(id: string): void;
  /** Drag and drop: before `beforeId`, or to the end. */
  onMoveGroup(id: string, beforeId?: string): void;
  onNewTerminal(projectId: string | null): void;
  onOpenClaude(projectId: string | null): void;
  onActivateTab(id: string): void;
  onCloseTab(id: string): void;
  onRenameTab(id: string, title: string): void;
  /** Right-click: open the color picker for a group, a project or a terminal. */
  onColorMenu(kind: 'group' | 'project' | 'tab', id: string, x: number, y: number): void;
  /** Show/hide the project's working tree. */
  onToggleFiles(projectId: string): void;
  onToggleGit(projectId: string): void;
  /** Edit the project's own snippets. */
  onEditSnippets(projectId: string): void;
  /** List the project's past Claude sessions (to resume one). */
  onClaudeSessions(projectId: string): void;
  onOpenDiff(projectId: string, repoRoot: string, relPath: string, staged: boolean): void;
  onOpenFile(projectId: string, path: string): void;
  /** Open what Claude changed in a file (from a terminal's "Claude changed" list). */
  onOpenClaudeDiff(tabId: string, path: string, label: string): void;
  /** Review every file Claude changed in a terminal in one tab. */
  onReviewClaudeEdits(tabId: string): void;
  /** Path of the file in the active tab (highlighted in the tree). */
  activeFilePath: string | undefined;
}

function GitIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.3">
        <circle cx="4.5" cy="3.5" r="1.6" />
        <circle cx="4.5" cy="12.5" r="1.6" />
        <circle cx="11.5" cy="5" r="1.6" />
        <path d="M4.5 5.1v5.8M11.5 6.6c0 3-7 2-7 4.3" />
      </g>
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.5 3.5h4.2l1.4 1.5h7.4v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** ↑ to push / ↓ to pull / ⇡ not published, next to the project name. */
function SyncBadge({ dir }: { dir: string }) {
  const sync = useProjectSync(dir);
  if (!sync) {
    return null;
  }
  const text = describeSync(sync);
  if (!text) {
    return null;
  }
  return (
    <span className="project-sync" title={text}>
      {!sync.upstream ? '⇡' : `${sync.behind > 0 ? `↓${sync.behind}` : ''}${sync.ahead > 0 ? `↑${sync.ahead}` : ''}`}
    </span>
  );
}

/** A few stacked folders: a sidebar group. */
function GroupIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
        <path d="M3.5 5.5V4a1 1 0 0 1 1-1h3l1.2 1.3h4.8a1 1 0 0 1 1 1V10" />
        <path d="M1.5 7a1 1 0 0 1 1-1h3.2l1.3 1.4h4.5a1 1 0 0 1 1 1v4.1a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
      </g>
    </svg>
  );
}

function NewGroupIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
        <path d="M8 13.5H2.5a1 1 0 0 1-1-1v-9h4.2l1.4 1.5h7.4V8" />
        <path d="M12.5 10v5M10 12.5h5" />
      </g>
    </svg>
  );
}

const DRAG_PROJECT = 'application/x-nterm-project';
const DRAG_GROUP = 'application/x-nterm-group';

/** What is being dragged (dataTransfer can't be read during dragover, only its types). */
type Dragging = { kind: 'project' | 'group'; id: string };

/** Where the terminal is relative to its project root ("" = at the root). */
function relativeLocation(cwd: string, root: string | undefined): string {
  if (!cwd) {
    return '';
  }
  if (!root) {
    return cwd;
  }
  if (samePath(cwd, root)) {
    return '';
  }
  const r = root.replace(/[\\/]+$/, '');
  if (cwd.toLowerCase().startsWith(`${r.toLowerCase()}\\`) || cwd.toLowerCase().startsWith(`${r.toLowerCase()}/`)) {
    return cwd.slice(r.length + 1);
  }
  return cwd;
}

export function Sidebar(props: Props) {
  const { groups, projects, peacock, tabs, activeTabId, activeProjectId } = props;
  const [editingTabId, setEditingTabId] = useState<string | undefined>();
  const [editingProjectId, setEditingProjectId] = useState<string | undefined>();
  const [editingGroupId, setEditingGroupId] = useState<string | undefined>();
  const onScroll = useFadingScrollbar();
  const claudeStatus = useClaudeStatus((s) => s.byTab);
  const claudeContext = useClaudeContext((s) => s.byTab);
  useGitSyncPolling(projects.map((p) => p.path));
  const [dragging, setDragging] = useState<Dragging | undefined>();
  /**
   * Drop indicator: "p:<id>" before a project, "pa:<id>" after it, "g:<id>" into/before a group,
   * "end" the bottom zone.
   */
  const [dropTarget, setDropTarget] = useState<string | undefined>();
  /** Right-click menu of a project. */
  const [menu, setMenu] = useState<{ projectId: string; x: number; y: number } | undefined>();
  // Files and diffs live in the tree and the tab bar; the sidebar lists terminals only.
  const terminalsOf = (projectId: string | null): Tab[] =>
    tabsOf(tabs, projectId).filter((t) => t.kind !== 'file' && t.kind !== 'diff');
  const ungrouped = terminalsOf(null);
  const groupIds = new Set(groups.map((g) => g.id));
  const projectsIn = (groupId: string | null): Project[] =>
    projects.filter((p) => (p.groupId && groupIds.has(p.groupId) ? p.groupId : null) === groupId);
  const looseProjects = projectsIn(null);
  /** The group a project is shown in (a stale groupId counts as no group). */
  const groupOf = (p: Project): string | null => (p.groupId && groupIds.has(p.groupId) ? p.groupId : null);

  const renderTab = (tab: Tab, root: string | undefined) => {
    const rel = relativeLocation(tab.cwd, root);
    // Don't repeat the folder when the title already is that folder's name.
    const where = rel && rel.toLowerCase() !== tab.title.toLowerCase() ? rel : '';
    const color = effectiveColor(tab, projects, peacock);
    return (
      <Fragment key={tab.id}>
      <div
        className={`side-tab${tab.id === activeTabId ? ' active' : ''}${color ? ' colored' : ''}`}
        style={colorStyle(color)}
        onContextMenu={(e) => {
          e.preventDefault();
          props.onColorMenu('tab', tab.id, e.clientX, e.clientY);
        }}
        title={tab.cwd || '~'}
        onClick={() => props.onActivateTab(tab.id)}
        onDoubleClick={() => setEditingTabId(tab.id)}
      >
        <span className="side-tab-icon">{tab.startupCommand === 'claude' ? '✳' : '›'}</span>
        <EditableTitle
          className="side-tab-title"
          value={tab.title}
          editing={tab.id === editingTabId}
          onCommit={(v) => {
            setEditingTabId(undefined);
            props.onRenameTab(tab.id, v);
          }}
          onCancel={() => setEditingTabId(undefined)}
        />
        {where && <span className="side-tab-where">{where}</span>}
        <ClaudeContextBadge context={claudeContext[tab.id]} />
        <ClaudeStatusIcon status={claudeStatus[tab.id]} />
        {!tab.started && <span className="side-tab-idle" title="Not started yet — click to start" />}
        <button
          className="icon-btn side-tab-close"
          title="Close terminal"
          onClick={(e) => {
            e.stopPropagation();
            props.onCloseTab(tab.id);
          }}
        >
          ×
        </button>
      </div>
      <ClaudeActivityLine status={claudeStatus[tab.id]} />
      <DevUrlsLine tabId={tab.id} />
      <ClaudeEdits tabId={tab.id} root={root} onOpenDiff={props.onOpenClaudeDiff} onReview={props.onReviewClaudeEdits} />
      </Fragment>
    );
  };

  const endDrag = (): void => {
    setDragging(undefined);
    setDropTarget(undefined);
  };

  /** dragover handler factory: accept only the given kinds and show `target` as the drop indicator. */
  const allowDrop = (kinds: Dragging['kind'][], target: string) => (e: DragEvent) => {
    const types = e.dataTransfer.types;
    const kind = types.includes(DRAG_PROJECT) ? 'project' : types.includes(DRAG_GROUP) ? 'group' : undefined;
    if (kind && kinds.includes(kind)) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget(target);
    }
  };

  const leaveDrop = (target: string) => () => setDropTarget((t) => (t === target ? undefined : t));

  /** Runs `fn` with the dragged item's id, if the drop is of the given kind. */
  const takeDrop = (e: DragEvent, kind: Dragging['kind'], fn: (id: string) => void): boolean => {
    const id = e.dataTransfer.getData(kind === 'project' ? DRAG_PROJECT : DRAG_GROUP);
    if (!id) {
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    fn(id);
    return true;
  };

  /** Right-click menu of a project: color, groups (added at the end of the group), rename, remove. */
  const projectMenuItems = (projectId: string, x: number, y: number): MenuItem[] => {
    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      return [];
    }
    const current = groupOf(project);
    const items: MenuItem[] = [
      { label: 'Change color…', onSelect: () => props.onColorMenu('project', project.id, x, y) },
    ];
    groups
      .filter((g) => g.id !== current)
      .forEach((g, i) => {
        items.push({
          label: `${current ? 'Move' : 'Add'} to group “${g.name}”`,
          separatorBefore: i === 0,
          onSelect: () => {
            props.onPlaceProject(project.id, g.id);
            // Show where it went.
            if (g.collapsed) {
              props.onToggleGroupCollapsed(g.id);
            }
          },
        });
      });
    items.push({
      label: 'Add to a new group…',
      separatorBefore: groups.every((g) => g.id === current),
      onSelect: () => {
        const id = props.onAddGroup();
        props.onPlaceProject(project.id, id);
        setEditingGroupId(id);
      },
    });
    if (current) {
      items.push({ label: 'Remove from group', onSelect: () => props.onPlaceProject(project.id, null) });
    }
    items.push(
      { label: 'Claude sessions…', separatorBefore: true, onSelect: () => props.onClaudeSessions(project.id) },
      {
        label: project.snippets ? `Snippets… (${project.snippets.length})` : 'Snippets…',
        onSelect: () => props.onEditSnippets(project.id),
      },
      { label: 'Rename', separatorBefore: true, onSelect: () => setEditingProjectId(project.id) },
      { label: 'Remove from sidebar', onSelect: () => props.onRemoveProject(project.id) },
    );
    return items;
  };

  const renderProject = (project: Project) => {
    const projectTabs = terminalsOf(project.id);
    // The most urgent Claude status among its terminals (waiting > done > working).
    const projectStatus = summarize(projectTabs.map((t) => claudeStatus[t.id]));
    const selected = activeProjectId === project.id;
    const pColor = projectColor(project, peacock);
    const fromPeacock = !project.color && peacock[project.id] !== undefined;
    const before = `p:${project.id}`;
    const after = `pa:${project.id}`;
    // Upper half of the header = drop before this project, lower half = after it.
    const isLowerHalf = (e: DragEvent): boolean => {
      const r = e.currentTarget.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    };
    return (
      <section key={project.id} className="project">
        <div
          className={`project-header${selected ? ' selected' : ''}${dropTarget === before ? ' drop-target' : ''}${dropTarget === after ? ' drop-after' : ''}${pColor ? ' colored' : ''}`}
          style={colorStyle(pColor)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ projectId: project.id, x: e.clientX, y: e.clientY });
          }}
          title={`${project.path}\nDouble-click to rename · right-click for color and groups · drag to move it`}
          draggable={editingProjectId !== project.id}
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_PROJECT, project.id);
            e.dataTransfer.effectAllowed = 'move';
            setDragging({ kind: 'project', id: project.id });
          }}
          onDragEnd={endDrag}
          onDragOver={(e) => allowDrop(['project'], isLowerHalf(e) ? after : before)(e)}
          onDragLeave={() => setDropTarget((t) => (t === before || t === after ? undefined : t))}
          onDrop={(e) => {
            // Dropped on a project: go right before or after it, in its group.
            const lower = isLowerHalf(e);
            const group = groupOf(project);
            takeDrop(e, 'project', (id) => {
              if (id === project.id) {
                return;
              }
              if (!lower) {
                props.onPlaceProject(id, group, project.id);
                return;
              }
              const siblings = projectsIn(group).filter((p) => p.id !== id);
              const next = siblings[siblings.findIndex((p) => p.id === project.id) + 1];
              props.onPlaceProject(id, group, next?.id);
            });
            endDrag();
          }}
          onClick={() => props.onSelectProject(project.id)}
          onDoubleClick={() => setEditingProjectId(project.id)}
        >
          <button
            className="icon-btn chevron"
            title={project.collapsed ? 'Expand' : 'Collapse'}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleCollapsed(project.id);
            }}
          >
            {project.collapsed ? '▸' : '▾'}
          </button>
          <span
            className={`project-dot${fromPeacock ? ' peacock' : ''}`}
            title={fromPeacock ? 'Color from Peacock (.vscode/settings.json)' : undefined}
          />
          <EditableTitle
            className="project-name"
            value={project.name}
            editing={editingProjectId === project.id}
            onCommit={(v) => {
              setEditingProjectId(undefined);
              props.onRenameProject(project.id, v);
            }}
            onCancel={() => setEditingProjectId(undefined)}
          />
          <ClaudeStatusIcon status={projectStatus} prefix={projectTabs.find((t) => claudeStatus[t.id] === projectStatus)?.title} />
          <SyncBadge dir={project.path} />
          {project.collapsed && projectTabs.length > 0 && <span className="project-count">{projectTabs.length}</span>}
          <button
            className={`icon-btn files-toggle${project.filesOpen ? ' on' : ''}`}
            title={project.filesOpen ? 'Hide files' : 'Show files (working tree)'}
            aria-pressed={project.filesOpen === true}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleFiles(project.id);
            }}
          >
            <FolderIcon />
          </button>
          <button
            className={`icon-btn files-toggle${project.gitOpen ? ' on' : ''}`}
            title={project.gitOpen ? 'Hide source control' : 'Source control (git)'}
            aria-pressed={project.gitOpen === true}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleGit(project.id);
            }}
          >
            <GitIcon />
          </button>
          <span className="project-actions">
            <button
              className="icon-btn"
              title="New terminal in this project"
              onClick={(e) => {
                e.stopPropagation();
                props.onNewTerminal(project.id);
              }}
            >
              ＋
            </button>
            <button
              className="icon-btn"
              title="Open Claude here"
              onClick={(e) => {
                e.stopPropagation();
                props.onOpenClaude(project.id);
              }}
            >
              ✳
            </button>
            <button
              className="icon-btn"
              title="Remove project from sidebar (the folder is not deleted)"
              onClick={(e) => {
                e.stopPropagation();
                props.onRemoveProject(project.id);
              }}
            >
              ×
            </button>
          </span>
        </div>
        {!project.collapsed && projectTabs.map((t) => renderTab(t, project.path))}
        {!project.collapsed && project.gitOpen && (
          <GitPanel
            projectDir={project.path}
            onOpenDiff={(root, rel, staged) => props.onOpenDiff(project.id, root, rel, staged)}
            onOpenFile={(p) => props.onOpenFile(project.id, p)}
          />
        )}
        {!project.collapsed && project.filesOpen && (
          <FileTree
            root={project.path}
            activeFilePath={props.activeFilePath}
            onOpenFile={(path) => props.onOpenFile(project.id, path)}
          />
        )}
      </section>
    );
  };

  const renderGroup = (group: ProjectGroup) => {
    const members = projectsIn(group.id);
    const target = `g:${group.id}`;
    const color = group.color;
    return (
      <section
        key={group.id}
        className={`group${color ? ' colored' : ''}${group.collapsed ? ' collapsed' : ''}`}
        style={colorStyle(color)}
      >
        <div
          className={`group-header${dropTarget === target ? (dragging?.kind === 'group' ? ' drop-before' : ' drop-into') : ''}`}
          title={`${group.name}\nDrag projects here · double-click to rename · right-click for color`}
          draggable={editingGroupId !== group.id}
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_GROUP, group.id);
            e.dataTransfer.effectAllowed = 'move';
            setDragging({ kind: 'group', id: group.id });
          }}
          onDragEnd={endDrag}
          onDragOver={allowDrop(['project', 'group'], target)}
          onDragLeave={leaveDrop(target)}
          onDrop={(e) => {
            // A project goes into the group (at its end); a group is placed before this one.
            if (!takeDrop(e, 'project', (id) => props.onPlaceProject(id, group.id))) {
              takeDrop(e, 'group', (id) => props.onMoveGroup(id, group.id));
            }
            endDrag();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            props.onColorMenu('group', group.id, e.clientX, e.clientY);
          }}
          onDoubleClick={() => setEditingGroupId(group.id)}
        >
          <button
            className="icon-btn chevron"
            title={group.collapsed ? 'Expand' : 'Collapse'}
            onClick={(e) => {
              e.stopPropagation();
              props.onToggleGroupCollapsed(group.id);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {group.collapsed ? '▸' : '▾'}
          </button>
          <span className="group-icon">
            <GroupIcon />
          </span>
          <EditableTitle
            className="group-name"
            value={group.name}
            editing={editingGroupId === group.id}
            onCommit={(v) => {
              setEditingGroupId(undefined);
              props.onRenameGroup(group.id, v);
            }}
            onCancel={() => setEditingGroupId(undefined)}
          />
          <span className="group-count" title={`${members.length} project(s)`}>
            {members.length}
          </span>
          <span className="project-actions">
            <button
              className="icon-btn"
              title="Delete group (its projects stay in the sidebar)"
              onClick={(e) => {
                e.stopPropagation();
                props.onRemoveGroup(group.id);
              }}
            >
              ×
            </button>
          </span>
        </div>
        {!group.collapsed && (
          <div className="group-body">
            {members.map(renderProject)}
            {members.length === 0 && (
              <div
                className={`group-empty${dropTarget === target ? ' drop-into' : ''}`}
                onDragOver={allowDrop(['project'], target)}
                onDragLeave={leaveDrop(target)}
                onDrop={(e) => {
                  takeDrop(e, 'project', (id) => props.onPlaceProject(id, group.id));
                  endDrag();
                }}
              >
                Drag projects here
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  // Shown while dragging: drop a project here to take it out of its group, or a group to move it last.
  const draggedProject = dragging?.kind === 'project' ? projects.find((p) => p.id === dragging.id) : undefined;
  const showEndZone =
    groups.length > 0 && ((draggedProject !== undefined && draggedProject.groupId !== undefined) || dragging?.kind === 'group');

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span>PROJECTS</span>
        <span className="sidebar-header-actions">
          <button
            className="icon-btn"
            title="New group"
            onClick={() => {
              const id = props.onAddGroup();
              setEditingGroupId(id);
            }}
          >
            <NewGroupIcon />
          </button>
          <button className="icon-btn" title="Add project folder" onClick={props.onAddProject}>
            ＋
          </button>
        </span>
      </div>
      <div className="sidebar-scroll fading-scrollbar" onScroll={onScroll}>
        {projects.length === 0 && groups.length === 0 && (
          <button className="sidebar-empty" onClick={props.onAddProject}>
            Add a project folder…
          </button>
        )}
        {groups.map(renderGroup)}
        {looseProjects.map(renderProject)}
        {showEndZone && (
          <div
            className={`sidebar-drop-end${dropTarget === 'end' ? ' drop-into' : ''}`}
            onDragOver={allowDrop(['project', 'group'], 'end')}
            onDragLeave={leaveDrop('end')}
            onDrop={(e) => {
              if (!takeDrop(e, 'project', (id) => props.onPlaceProject(id, null))) {
                takeDrop(e, 'group', (id) => props.onMoveGroup(id));
              }
              endDrag();
            }}
          >
            {dragging?.kind === 'group' ? 'Move group to the end' : 'Drop here to take it out of the group'}
          </div>
        )}
        {ungrouped.length > 0 && (
          <section className="project">
            <div
              className={`project-header ungrouped${activeProjectId === null ? ' selected' : ''}`}
              onClick={() => props.onSelectProject(null)}
            >
              <span className="project-name">Other terminals</span>
              <span className="project-actions">
                <button
                  className="icon-btn"
                  title="New terminal"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onNewTerminal(null);
                  }}
                >
                  ＋
                </button>
              </span>
            </div>
            {ungrouped.map((t) => renderTab(t, undefined))}
          </section>
        )}
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={projectMenuItems(menu.projectId, menu.x, menu.y)} onClose={() => setMenu(undefined)} />
      )}
    </aside>
  );
}
