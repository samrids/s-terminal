import { create } from 'zustand';
import { basename, dirname } from '../lib/fs-watch';
import { forgetOutput } from '../lib/terminal-output';
import { isClaudeSessionId } from '../../shared/types';
import type { AppConfig, Project, ProjectGroup, ShellKind, Snippet, TabState } from '../../shared/types';
import { cleanSnippets } from '../lib/snippets';

/** Runtime tab state on top of what is persisted. */
export interface Tab extends TabState {
  renamed: boolean;
  /** Title from the cwd folder name or OSC 0/2; shown whenever the user hasn't renamed the tab. */
  autoTitle: string;
  /** Shells are spawned lazily: a restored tab starts only when it is first shown. */
  started: boolean;
  /** File tabs: the editor has unsaved changes. */
  dirty: boolean;
  /**
   * Diff tabs: what to compare (repo-relative path; staged = HEAD->index, else index->working tree).
   * With claudeSession: the file before Claude's first edit in that terminal -> the file now
   * (relPath is then only a label). With review: every file Claude changed in that terminal (tab
   * id) this turn, one after another (no filePath; relPath and staged unused).
   */
  diff?: { relPath: string; staged: boolean; claudeSession?: string; review?: string };
  /** File tabs: move the cursor to this position (1-based); a new token re-applies it. */
  reveal?: FileReveal;
  /**
   * Opened to resume a past Claude session (claudeSession): resume it when the shell starts even
   * if "Resume Claude sessions after a restart" is off. Not saved.
   */
  resumeOnStart?: boolean;
}

export interface FileReveal {
  line: number;
  col?: number;
  token: number;
}

let revealToken = 0;

export const isFileTab = (t: Tab): boolean => t.kind === 'file';

export interface NewTabOptions {
  projectId?: string | null;
  cwd?: string;
  shell?: ShellKind;
  title?: string;
  startupCommand?: string;
  /** Resume this Claude Code session (`claude --resume <id>`) when the shell starts. */
  resumeClaude?: string;
}

/** Key for "the group a tab belongs to"; ungrouped tabs share one key. */
export const UNGROUPED = '__ungrouped__';
export const groupKey = (projectId: string | null): string => projectId ?? UNGROUPED;

interface WorkspaceState {
  hydrated: boolean;
  /** Sidebar groups, in display order. */
  groups: ProjectGroup[];
  /** Projects in display order (a group shows its own projects in this order). */
  projects: Project[];
  tabs: Tab[];
  activeTabId: string | undefined;
  /** Selected group in the sidebar (may have no tabs yet). null = Ungrouped. */
  activeProjectId: string | null;
  lastTabByGroup: Record<string, string>;
  defaultShell: ShellKind;
  sidebarVisible: boolean;
  /** Peacock colors read from each project's .vscode/settings.json (not saved; re-read on start/focus). */
  peacock: Record<string, string>;

  hydrate(config: AppConfig): void;
  toPersisted(): Pick<AppConfig, 'groups' | 'projects' | 'tabs' | 'activeTabId'>;

  addProject(path: string): string;
  removeProject(id: string): void;
  /**
   * Move a project into `groupId` (null = no group), right before `beforeId`
   * (a project in that group) or, without one, to the end of that group.
   */
  placeProject(id: string, groupId: string | null, beforeId?: string): void;
  /** Returns the new group's id. */
  addGroup(name?: string): string;
  /** An empty name keeps the current one. */
  renameGroup(id: string, name: string): void;
  /** Deletes only the group: its projects stay in the sidebar, ungrouped. */
  removeGroup(id: string): void;
  /** Move a group right before `beforeId` (undefined = to the end). */
  moveGroup(id: string, beforeId?: string): void;
  toggleGroupCollapsed(id: string): void;
  setGroupColor(id: string, color: string | undefined): void;
  toggleCollapsed(id: string): void;
  /** An empty name reverts to the folder name. */
  renameProject(id: string, name: string): void;
  selectProject(id: string | null): void;

  newTab(opts?: NewTabOptions): string;
  closeTab(id: string): void;
  /**
   * Reopen the most recently closed tab (Ctrl+Shift+T): a terminal gets a new shell in the same
   * folder (and resumes its Claude session if Claude still ran in it); a file opens again.
   * Returns the tab's id, or undefined when nothing is left to reopen.
   */
  reopenClosedTab(): string | undefined;
  /** Move a tab within its group right before `beforeId` (undefined = to the end). */
  moveTab(id: string, beforeId?: string): void;
  activate(id: string): void;
  /** +1 = next, -1 = previous within the active group (wraps around). */
  cycle(delta: 1 | -1): void;
  rename(id: string, title: string): void;
  setAutoTitle(id: string, title: string): void;
  setCwd(id: string, cwd: string): void;
  /** Claude Code's session in a terminal (undefined = `claude` exited). */
  setClaudeSession(id: string, session: string | undefined): void;
  toggleSidebar(): void;
  /** Open a file in its project (or focus the tab if it is already open). */
  /** Opens (or activates) a file tab; `at` moves the cursor to that line/column. */
  openFile(projectId: string | null, path: string, at?: { line: number; col?: number }): string;
  setDirty(id: string, dirty: boolean): void;
  /** A file or folder was renamed on disk: file tabs at or under `from` follow it to `to`. */
  moveFilePath(from: string, to: string): void;
  toggleFiles(projectId: string): void;
  toggleGit(projectId: string): void;
  /** Open (or focus) the diff of one changed file. */
  openDiff(projectId: string | null, repoRoot: string, relPath: string, staged: boolean): string;
  /** Open (or focus) what Claude changed in a file: before its first edit in that terminal -> now. */
  openClaudeDiff(projectId: string | null, sessionId: string, filePath: string, label: string): string;
  /** Open (or focus) the review of every file Claude changed in a terminal this turn. */
  openClaudeReview(terminalTabId: string): string | undefined;
  setPeacock(colors: Record<string, string>): void;
  /** undefined = no color (a tab then shows its project's color). */
  setProjectColor(id: string, color: string | undefined): void;
  setTabColor(id: string, color: string | undefined): void;
  /** A project's own snippets (an empty list removes them). */
  setProjectSnippets(id: string, snippets: Snippet[]): void;
}

/** A color set in s-terminal wins over the project's Peacock color. */
export function projectColor(project: Project | undefined, peacock: Record<string, string>): string | undefined {
  return project ? (project.color ?? peacock[project.id]) : undefined;
}

/** A tab's own color wins over its project's color (which may come from Peacock). */
export function effectiveColor(tab: Tab, projects: Project[], peacock: Record<string, string>): string | undefined {
  return tab.color ?? projectColor(projects.find((p) => p.id === tab.projectId), peacock);
}

function withColor<T extends { color?: string }>(item: T, color: string | undefined): T {
  const next = { ...item };
  if (color) {
    next.color = color;
  } else {
    delete next.color;
  }
  return next;
}

/**
 * Claude Code sets the terminal title to its session title (the AI-made "ai-title", or the name
 * given with /rename) behind a status glyph it animates: "✳ Fix login bug" when idle, spinner
 * frames such as "◑ Fix login bug" while working. Tabs show Claude's status themselves, so the
 * glyph is dropped: the title stays still (no re-render or config save per frame) and a glyph
 * caught mid-animation is never saved. Dingbats (✢ ✳ ✶ ✻ ✽), geometric shapes (◐ ◑ ◒ ◓),
 * Braille spinners and dots, followed by a space.
 */
const STATUS_GLYPH = /^[\u00b7\u2022\u2217\u25a0-\u25ff\u2700-\u27bf\u2800-\u28ff]\s+(?=\S)/u;

export function stripStatusGlyph(title: string): string {
  return title.replace(STATUS_GLYPH, '');
}

export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => p.replace(/[\\/]+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

function patch(tabs: Tab[], id: string, fn: (t: Tab) => Tab): Tab[] {
  return tabs.map((t) => (t.id === id ? fn(t) : t));
}

/** Tabs of one group in display order. */
export function tabsOf(tabs: Tab[], projectId: string | null): Tab[] {
  return tabs.filter((t) => t.projectId === projectId).sort((a, b) => a.order - b.order);
}

/** Give the tabs of one group the orders 0, 1, 2, ... in the order of `ids`. */
function renumber(tabs: Tab[], ids: string[]): Tab[] {
  const order = new Map(ids.map((id, i) => [id, i]));
  return tabs.map((t) => {
    const i = order.get(t.id);
    return i === undefined || t.order === i ? t : { ...t, order: i };
  });
}

/** A closed tab that Ctrl+Shift+T can bring back (this session only), and where it was. */
interface ClosedTab {
  tab: Tab;
  index: number;
}

const MAX_CLOSED = 20;
const closedTabs: ClosedTab[] = [];

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  hydrated: false,
  groups: [],
  projects: [],
  tabs: [],
  activeTabId: undefined,
  activeProjectId: null,
  lastTabByGroup: {},
  defaultShell: 'pwsh',
  sidebarVisible: true,
  peacock: {},

  hydrate(config) {
    const groups = [...config.groups].sort((a, b) => a.order - b.order);
    const projects = [...config.projects].sort((a, b) => a.order - b.order);
    const tabs: Tab[] = config.tabs.map((t) => ({
      ...t,
      renamed: t.renamed === true,
      // Titles saved before glyphs were stripped may still carry one.
      title: t.renamed ? t.title : stripStatusGlyph(t.title),
      autoTitle: t.kind === 'file' && t.filePath ? basename(t.filePath) : t.renamed ? folderName(t.cwd) : stripStatusGlyph(t.title),
      started: false,
      dirty: false,
    }));
    set({ hydrated: true, groups, projects, tabs, defaultShell: config.settings.defaultShell });

    const saved = config.activeTabId && tabs.find((t) => t.id === config.activeTabId);
    if (saved) {
      get().activate(saved.id);
    } else if (projects.length > 0) {
      get().selectProject(projects[0].id);
    } else {
      get().newTab({ projectId: null });
    }
  },

  toPersisted() {
    const { groups, projects, tabs, activeTabId } = get();
    // Diff tabs are cheap to reopen and their content is transient: never saved.
    const kept = tabs.filter((t) => t.kind !== 'diff' && (t.projectId !== null || t.pinned));
    return {
      groups: groups.map((g, i) => ({ ...g, order: i })),
      projects: projects.map((p, i) => ({ ...p, order: i })),
      tabs: kept.map((t) => {
        const out: TabState = {
          id: t.id,
          projectId: t.projectId,
          title: t.title,
          renamed: t.renamed,
          cwd: t.cwd,
          shell: t.shell,
          pinned: t.pinned,
          order: t.order,
        };
        if (t.color) {
          out.color = t.color;
        }
        if (t.startupCommand) {
          out.startupCommand = t.startupCommand;
        }
        if (t.claudeSession && t.kind !== 'file') {
          out.claudeSession = t.claudeSession;
        }
        if (t.kind === 'file' && t.filePath) {
          out.kind = 'file';
          out.filePath = t.filePath;
        }
        return out;
      }),
      activeTabId: kept.some((t) => t.id === activeTabId) ? activeTabId : undefined,
    };
  },

  addProject(path) {
    const existing = get().projects.find((p) => samePath(p.path, path));
    if (existing) {
      get().selectProject(existing.id);
      return existing.id;
    }
    const project: Project = {
      id: crypto.randomUUID(),
      name: folderName(path),
      path,
      collapsed: false,
      order: get().projects.length,
    };
    set({ projects: [...get().projects, project] });
    // A new project starts with one terminal at its root.
    get().newTab({ projectId: project.id });
    return project.id;
  },

  removeProject(id) {
    const { projects, tabs, activeProjectId } = get();
    for (const t of tabs) {
      if (t.projectId === id) {
        forgetOutput(t.id);
      }
    }
    set({
      projects: projects.filter((p) => p.id !== id).map((p, i) => ({ ...p, order: i })),
      // Closing the tabs unmounts their TerminalViews, which kills the shells.
      tabs: tabs.filter((t) => t.projectId !== id),
    });
    if (activeProjectId === id) {
      const next = get().projects[0];
      if (next) {
        get().selectProject(next.id);
      } else {
        get().selectProject(null);
      }
    }
  },

  placeProject(id, groupId, beforeId) {
    const projects = [...get().projects];
    const from = projects.findIndex((p) => p.id === id);
    if (from === -1 || id === beforeId) {
      return;
    }
    const [taken] = projects.splice(from, 1);
    const moved: Project = { ...taken };
    if (groupId && get().groups.some((g) => g.id === groupId)) {
      moved.groupId = groupId;
    } else {
      delete moved.groupId;
    }
    let at = beforeId ? projects.findIndex((p) => p.id === beforeId) : -1;
    if (at === -1) {
      // End of the group: right after its last project (or at the very end).
      const sameGroup = (p: Project): boolean => (p.groupId ?? null) === (moved.groupId ?? null);
      const last = projects.findLastIndex(sameGroup);
      at = last === -1 ? projects.length : last + 1;
    }
    projects.splice(at, 0, moved);
    set({ projects: projects.map((p, i) => ({ ...p, order: i })) });
  },

  addGroup(name) {
    const group: ProjectGroup = {
      id: crypto.randomUUID(),
      name: name?.trim().slice(0, 200) || 'New group',
      collapsed: false,
      order: get().groups.length,
    };
    set({ groups: [...get().groups, group] });
    return group.id;
  },

  renameGroup(id, name) {
    const trimmed = name.trim().slice(0, 200);
    if (trimmed) {
      set({ groups: get().groups.map((g) => (g.id === id ? { ...g, name: trimmed } : g)) });
    }
  },

  removeGroup(id) {
    set({
      groups: get().groups.filter((g) => g.id !== id).map((g, i) => ({ ...g, order: i })),
      projects: get().projects.map((p) => {
        if (p.groupId !== id) {
          return p;
        }
        const next = { ...p };
        delete next.groupId;
        return next;
      }),
    });
  },

  moveGroup(id, beforeId) {
    const groups = [...get().groups];
    const from = groups.findIndex((g) => g.id === id);
    if (from === -1 || id === beforeId) {
      return;
    }
    const [moved] = groups.splice(from, 1);
    const at = beforeId ? groups.findIndex((g) => g.id === beforeId) : -1;
    groups.splice(at === -1 ? groups.length : at, 0, moved);
    set({ groups: groups.map((g, i) => ({ ...g, order: i })) });
  },

  toggleGroupCollapsed(id) {
    set({ groups: get().groups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g)) });
  },

  setGroupColor(id, color) {
    set({ groups: get().groups.map((g) => (g.id === id ? withColor(g, color) : g)) });
  },

  renameProject(id, name) {
    const trimmed = name.trim().slice(0, 200);
    set({
      projects: get().projects.map((p) => (p.id === id ? { ...p, name: trimmed || folderName(p.path) } : p)),
    });
  },

  toggleCollapsed(id) {
    set({ projects: get().projects.map((p) => (p.id === id ? { ...p, collapsed: !p.collapsed } : p)) });
  },

  selectProject(id) {
    const { tabs, lastTabByGroup } = get();
    const group = tabsOf(tabs, id);
    const remembered = group.find((t) => t.id === lastTabByGroup[groupKey(id)]);
    const target = remembered ?? group[0];
    if (target) {
      get().activate(target.id);
    } else {
      set({ activeProjectId: id, activeTabId: undefined });
    }
  },

  newTab(opts = {}) {
    const { tabs, projects, activeProjectId, defaultShell } = get();
    const projectId = opts.projectId !== undefined ? opts.projectId : activeProjectId;
    const project = projects.find((p) => p.id === projectId);
    // New terminals open at the project root (or home for ungrouped tabs).
    const cwd = opts.cwd ?? project?.path ?? '';
    const autoTitle = cwd ? folderName(cwd) : 'Terminal';
    const group = tabsOf(tabs, project ? project.id : null);
    const tab: Tab = {
      id: crypto.randomUUID(),
      projectId: project ? project.id : null,
      title: opts.title ?? autoTitle,
      renamed: opts.title !== undefined,
      autoTitle,
      cwd,
      shell: opts.shell ?? defaultShell,
      pinned: false,
      order: group.length > 0 ? Math.max(...group.map((t) => t.order)) + 1 : 0,
      started: false,
      dirty: false,
    };
    if (opts.startupCommand) {
      tab.startupCommand = opts.startupCommand;
    }
    if (opts.resumeClaude && isClaudeSessionId(opts.resumeClaude)) {
      tab.claudeSession = opts.resumeClaude;
      tab.resumeOnStart = true;
      // The resumed session is still Claude's: a restart without it starts a new one, like "Open Claude here".
      tab.startupCommand ??= 'claude';
    }
    set({ tabs: [...tabs, tab] });
    get().activate(tab.id);
    return tab.id;
  },

  closeTab(id) {
    const { tabs, activeTabId } = get();
    const tab = tabs.find((t) => t.id === id);
    if (!tab) {
      return;
    }
    const group = tabsOf(tabs, tab.projectId);
    const index = group.findIndex((t) => t.id === id);
    // Diff tabs are views of something else; reopening one makes little sense.
    if (tab.kind !== 'diff') {
      closedTabs.push({ tab, index });
      if (closedTabs.length > MAX_CLOSED) {
        closedTabs.shift();
      }
    }
    forgetOutput(id);
    set({ tabs: tabs.filter((t) => t.id !== id) });
    if (activeTabId === id) {
      const rest = group.filter((t) => t.id !== id);
      // Prefer the tab to the right, like most tab UIs; stay in the same project.
      const next = rest[Math.min(index, rest.length - 1)];
      if (next) {
        get().activate(next.id);
      } else {
        set({ activeTabId: undefined, activeProjectId: tab.projectId });
      }
    }
  },

  reopenClosedTab() {
    for (let entry = closedTabs.pop(); entry; entry = closedTabs.pop()) {
      const { tab, index } = entry;
      const { projects, tabs } = get();
      // A project removed since then: the tab comes back ungrouped (files need their project).
      const projectId = projects.some((p) => p.id === tab.projectId) ? tab.projectId : null;
      if (tab.kind === 'file') {
        if (!tab.filePath || !projectId) {
          continue;
        }
        return get().openFile(projectId, tab.filePath);
      }
      const reopened: Tab = { ...tab, id: crypto.randomUUID(), projectId, started: false, dirty: false };
      delete reopened.reveal;
      delete reopened.diff;
      const group = tabsOf(tabs, projectId).map((t) => t.id);
      group.splice(Math.min(index, group.length), 0, reopened.id);
      set({ tabs: renumber([...tabs, reopened], group) });
      get().activate(reopened.id);
      return reopened.id;
    }
    return undefined;
  },

  moveTab(id, beforeId) {
    const { tabs } = get();
    const tab = tabs.find((t) => t.id === id);
    if (!tab || id === beforeId) {
      return;
    }
    const group = tabsOf(tabs, tab.projectId)
      .map((t) => t.id)
      .filter((t) => t !== id);
    const at = beforeId ? group.indexOf(beforeId) : -1;
    group.splice(at === -1 ? group.length : at, 0, id);
    set({ tabs: renumber(tabs, group) });
  },

  activate(id) {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab) {
      return;
    }
    set({
      activeTabId: id,
      activeProjectId: tab.projectId,
      lastTabByGroup: { ...get().lastTabByGroup, [groupKey(tab.projectId)]: id },
      tabs: tab.started ? get().tabs : patch(get().tabs, id, (t) => ({ ...t, started: true })),
    });
  },

  cycle(delta) {
    const { tabs, activeTabId, activeProjectId } = get();
    const group = tabsOf(tabs, activeProjectId);
    if (group.length < 2) {
      return;
    }
    const i = group.findIndex((t) => t.id === activeTabId);
    get().activate(group[(i + delta + group.length) % group.length].id);
  },

  rename(id, title) {
    const trimmed = title.trim();
    set({
      tabs: patch(get().tabs, id, (t) =>
        // An empty name reverts to the automatic title.
        trimmed ? { ...t, title: trimmed, renamed: true } : { ...t, title: t.autoTitle, renamed: false },
      ),
    });
  },

  setAutoTitle(id, title) {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab || tab.autoTitle === title) {
      return; // unchanged: no re-render, no config save
    }
    set({
      tabs: patch(get().tabs, id, (t) => ({ ...t, autoTitle: title, title: t.renamed ? t.title : title })),
    });
  },

  setCwd(id, cwd) {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab || samePath(tab.cwd, cwd)) {
      return;
    }
    set({ tabs: patch(get().tabs, id, (t) => ({ ...t, cwd })) });
  },

  setClaudeSession(id, session) {
    const tab = get().tabs.find((t) => t.id === id);
    if (!tab || tab.claudeSession === session || (session !== undefined && !isClaudeSessionId(session))) {
      return;
    }
    set({
      tabs: patch(get().tabs, id, (t) => {
        const next = { ...t };
        if (session) {
          next.claudeSession = session;
        } else {
          delete next.claudeSession;
          delete next.resumeOnStart;
        }
        return next;
      }),
    });
  },

  toggleSidebar() {
    set({ sidebarVisible: !get().sidebarVisible });
  },

  openFile(projectId, path, at) {
    const lower = path.toLowerCase();
    const reveal = at ? { ...at, token: ++revealToken } : undefined;
    const existing = get().tabs.find((t) => t.kind === 'file' && t.filePath?.toLowerCase() === lower);
    if (existing) {
      if (reveal) {
        set({ tabs: patch(get().tabs, existing.id, (t) => ({ ...t, reveal })) });
      }
      get().activate(existing.id);
      return existing.id;
    }
    const { tabs, defaultShell } = get();
    const group = tabsOf(tabs, projectId);
    const name = basename(path);
    const tab: Tab = {
      id: crypto.randomUUID(),
      kind: 'file',
      filePath: path,
      projectId,
      title: name,
      renamed: false,
      autoTitle: name,
      cwd: dirname(path),
      shell: defaultShell,
      pinned: false,
      order: group.length > 0 ? Math.max(...group.map((t) => t.order)) + 1 : 0,
      started: false,
      dirty: false,
      reveal,
    };
    set({ tabs: [...tabs, tab] });
    get().activate(tab.id);
    return tab.id;
  },

  setPeacock(colors) {
    const prev = get().peacock;
    const same =
      Object.keys(prev).length === Object.keys(colors).length && Object.entries(colors).every(([k, v]) => prev[k] === v);
    if (!same) {
      set({ peacock: colors });
    }
  },

  moveFilePath(from, to) {
    const f = from.replace(/[\\/]+$/, '');
    const lower = f.toLowerCase();
    let changed = false;
    const tabs = get().tabs.map((t) => {
      const p = t.filePath;
      if (t.kind !== 'file' || !p) {
        return t;
      }
      const pl = p.toLowerCase();
      if (pl !== lower && !pl.startsWith(`${lower}\\`)) {
        return t;
      }
      changed = true;
      const filePath = to + p.slice(f.length);
      const name = basename(filePath);
      return { ...t, filePath, cwd: dirname(filePath), autoTitle: name, title: t.renamed ? t.title : name };
    });
    if (changed) {
      set({ tabs });
    }
  },

  setDirty(id, dirty) {
    const tab = get().tabs.find((t) => t.id === id);
    if (tab && tab.dirty !== dirty) {
      set({ tabs: patch(get().tabs, id, (t) => ({ ...t, dirty })) });
    }
  },

  toggleGit(projectId) {
    set({
      projects: get().projects.map((p) => {
        if (p.id !== projectId) {
          return p;
        }
        const next = { ...p, collapsed: false };
        if (p.gitOpen) {
          delete next.gitOpen;
        } else {
          next.gitOpen = true;
        }
        return next;
      }),
    });
  },

  openDiff(projectId, repoRoot, relPath, staged) {
    const existing = get().tabs.find(
      (t) =>
        t.kind === 'diff' &&
        !t.diff?.claudeSession &&
        t.diff?.relPath === relPath &&
        t.diff.staged === staged &&
        t.projectId === projectId,
    );
    if (existing) {
      get().activate(existing.id);
      return existing.id;
    }
    const { tabs, defaultShell } = get();
    const group = tabsOf(tabs, projectId);
    const filePath = `${repoRoot.replace(/[\\/]+$/, '')}\\${relPath.replace(/\//g, '\\')}`;
    const title = `${basename(filePath)} (${staged ? 'Index' : 'Working Tree'})`;
    const tab: Tab = {
      id: crypto.randomUUID(),
      kind: 'diff',
      filePath,
      diff: { relPath, staged },
      projectId,
      title,
      renamed: false,
      autoTitle: title,
      cwd: dirname(filePath),
      shell: defaultShell,
      pinned: false,
      order: group.length > 0 ? Math.max(...group.map((t) => t.order)) + 1 : 0,
      started: false,
      dirty: false,
    };
    set({ tabs: [...tabs, tab] });
    get().activate(tab.id);
    return tab.id;
  },

  openClaudeDiff(projectId, sessionId, filePath, label) {
    const lower = filePath.toLowerCase();
    const existing = get().tabs.find(
      (t) => t.kind === 'diff' && t.diff?.claudeSession === sessionId && t.filePath?.toLowerCase() === lower,
    );
    if (existing) {
      get().activate(existing.id);
      return existing.id;
    }
    const { tabs, defaultShell } = get();
    const group = tabsOf(tabs, projectId);
    const title = `${basename(filePath)} (Claude)`;
    const tab: Tab = {
      id: crypto.randomUUID(),
      kind: 'diff',
      filePath,
      diff: { relPath: label, staged: false, claudeSession: sessionId },
      projectId,
      title,
      renamed: false,
      autoTitle: title,
      cwd: dirname(filePath),
      shell: defaultShell,
      pinned: false,
      order: group.length > 0 ? Math.max(...group.map((x) => x.order)) + 1 : 0,
      started: false,
      dirty: false,
    };
    set({ tabs: [...tabs, tab] });
    get().activate(tab.id);
    return tab.id;
  },

  openClaudeReview(terminalTabId) {
    const { tabs, defaultShell } = get();
    const terminal = tabs.find((t) => t.id === terminalTabId);
    if (!terminal) {
      return undefined;
    }
    const existing = tabs.find((t) => t.kind === 'diff' && t.diff?.review === terminalTabId);
    if (existing) {
      get().activate(existing.id);
      return existing.id;
    }
    const group = tabsOf(tabs, terminal.projectId);
    const title = `Claude's changes (${terminal.title})`;
    const tab: Tab = {
      id: crypto.randomUUID(),
      kind: 'diff',
      diff: { relPath: '', staged: false, review: terminalTabId },
      projectId: terminal.projectId,
      title,
      renamed: false,
      autoTitle: title,
      cwd: terminal.cwd,
      shell: defaultShell,
      pinned: false,
      order: group.length > 0 ? Math.max(...group.map((x) => x.order)) + 1 : 0,
      started: false,
      dirty: false,
    };
    set({ tabs: [...tabs, tab] });
    get().activate(tab.id);
    return tab.id;
  },

  toggleFiles(projectId) {
    set({
      projects: get().projects.map((p) => {
        if (p.id !== projectId) {
          return p;
        }
        const next = { ...p, collapsed: false };
        if (p.filesOpen) {
          delete next.filesOpen;
        } else {
          next.filesOpen = true;
        }
        return next;
      }),
    });
  },

  setProjectColor(id, color) {
    set({ projects: get().projects.map((p) => (p.id === id ? withColor(p, color) : p)) });
  },

  setTabColor(id, color) {
    set({ tabs: patch(get().tabs, id, (t) => withColor(t, color)) });
  },

  setProjectSnippets(id, snippets) {
    const clean = cleanSnippets(snippets);
    set({
      projects: get().projects.map((p) => {
        if (p.id !== id) {
          return p;
        }
        const next: Project = { ...p, snippets: clean };
        if (clean.length === 0) {
          delete next.snippets;
        }
        return next;
      }),
    });
  },
}));
