import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  DEFAULT_SETTINGS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from '../shared/types';
import type { ClaudeSessionInfo, VersionInfo } from '../shared/types';
import { AboutDialog } from './components/AboutDialog';
import { AppMenu } from './components/AppMenu';
import { ClaudeInbox } from './components/ClaudeInbox';
import { ColorPicker } from './components/ColorPicker';
import { DiffView } from './components/DiffView';
import { FileView } from './components/FileView';
import { ImageView } from './components/ImageView';
import { QuickOpen } from './components/QuickOpen';
import { SettingsDialog } from './components/SettingsDialog';
import { SnippetsDialog } from './components/SnippetsDialog';
import { ClaudeSessions } from './components/ClaudeSessions';
import { ClaudeReview } from './components/ClaudeReview';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { Sidebar } from './components/Sidebar';
import { TabBar } from './components/TabBar';
import { TerminalView } from './components/TerminalView';
import type { TerminalStatus } from './components/TerminalView';
import type { TermProgress } from './lib/osc-progress';
import { imageMimeType } from './lib/image-files';
import { notifyCommand } from './lib/command-notify';
import { shortcutKey } from './lib/keys';
import { refreshPeacock } from './lib/peacock';
import { startClaudeEdits, useClaudeEdits } from './store/claude-edits-store';
import { attentionQueue, nextAttention, startClaudeStatus, useClaudeStatus } from './store/claude-status-store';
import { resumeCommand, startClaudeResume } from './lib/claude-resume';
import { startClaudeContext, useClaudeContext } from './store/claude-context-store';
import { useDevUrls } from './store/dev-urls-store';
import { setKeepOutput, startKeepingOutput } from './lib/terminal-output';
import { persistNow, useConfigStore } from './store/config-store';
import { folderName, stripStatusGlyph, tabsOf, useWorkspace } from './store/workspace-store';

/** Shells set the console title to their own executable path; that's noise, keep the folder name. */
function isUsefulTitle(title: string): boolean {
  const t = title.trim();
  return t.length > 0 && !/\.exe$/i.test(t);
}

export function App() {
  const loaded = useConfigStore((s) => s.loaded);
  const settings = useConfigStore((s) => s.config.settings);
  const load = useConfigStore((s) => s.load);
  const updateSettings = useConfigStore((s) => s.updateSettings);

  const ws = useWorkspace();
  const claudeByTab = useClaudeStatus((s) => s.byTab);
  const contextByTab = useClaudeContext((s) => s.byTab);
  const [versions, setVersions] = useState<VersionInfo | undefined>();
  const [statuses, setStatuses] = useState<Record<string, TerminalStatus>>({});
  /** OSC 9;4 progress per terminal tab. */
  const [progress, setProgress] = useState<Record<string, TermProgress>>({});
  const [focusToken, setFocusToken] = useState(0);
  const refocus = useCallback(() => setFocusToken((n) => n + 1), []);
  const [picker, setPicker] = useState<{ kind: 'group' | 'project' | 'tab'; id: string; x: number; y: number } | undefined>();
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Snippets being edited: the global ones (null) or a project's. */
  const [snippetsFor, setSnippetsFor] = useState<{ projectId: string | null } | undefined>();
  /** Project whose past Claude sessions are listed. */
  const [sessionsFor, setSessionsFor] = useState<string | undefined>();
  /** The last snippet pasted from Quick Open (a new object each time) and its terminal. */
  const [paste, setPaste] = useState<{ tabId: string; text: string; run: boolean } | undefined>();
  /** Why the show/hide shortcut could not be registered (shown in Settings). */
  const [hotkeyError, setHotkeyError] = useState<string | undefined>();
  const closePicker = useCallback(() => setPicker(undefined), []);
  /** Width while the sidebar edge is being dragged (saved to settings on release). */
  const [dragWidth, setDragWidth] = useState<number | undefined>();

  useEffect(() => {
    startClaudeEdits();
    startClaudeStatus();
    startClaudeResume();
    startClaudeContext();
    startKeepingOutput();
    void load().then(() => {
      useWorkspace.getState().hydrate(useConfigStore.getState().config);
      void refreshPeacock();
      // Save whenever projects/terminals change (main debounces and writes atomically).
      useWorkspace.subscribe((s, prev) => {
        if (
          s.groups !== prev.groups ||
          s.projects !== prev.projects ||
          s.tabs !== prev.tabs ||
          s.activeTabId !== prev.activeTabId
        ) {
          persistNow();
        }
        if (s.projects.length !== prev.projects.length) {
          void refreshPeacock();
        }
      });
    });
    void window.nterm.app.versions().then(setVersions);
    // Pick up Peacock color changes made in VS Code when coming back to this window.
    const onFocus = (): void => void refreshPeacock();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  // Main asks before closing the window while files have unsaved changes.
  const dirtyCount = ws.tabs.filter((t) => t.dirty).length;
  useEffect(() => {
    window.nterm.app.setDirtyCount(dirtyCount);
  }, [dirtyCount]);

  const closeTab = useCallback(
    (id: string) => {
      const finish = (): void => {
        useWorkspace.getState().closeTab(id);
        useClaudeEdits.getState().unregister(id);
        useClaudeStatus.getState().remove(id);
        useClaudeContext.getState().remove(id);
        useDevUrls.getState().remove(id);
        setProgress((p) => {
          if (!p[id]) {
            return p;
          }
          const next = { ...p };
          delete next[id];
          return next;
        });
        setStatuses((s) => {
          const next = { ...s };
          delete next[id];
          return next;
        });
        refocus();
      };
      const tab = useWorkspace.getState().tabs.find((t) => t.id === id);
      if (!tab?.dirty) {
        finish();
        return;
      }
      void window.nterm.dialog
        .confirm(`"${tab.title}" has unsaved changes.\n\nClose it without saving? Your changes will be lost.`, {
          title: 'Unsaved changes',
          okLabel: 'Close without saving',
          warning: true,
        })
        .then((ok) => {
          // The tab may have been closed some other way while the box was open.
          if (ok && useWorkspace.getState().tabs.some((t) => t.id === id)) {
            finish();
          } else {
            refocus();
          }
        });
    },
    [refocus],
  );

  const newTerminal = useCallback(
    (projectId?: string | null) => {
      useWorkspace.getState().newTab(projectId === undefined ? {} : { projectId });
      refocus();
    },
    [refocus],
  );

  /** A past Claude session in a new terminal of its project, in the folder it started in. */
  const resumeSession = useCallback(
    (projectId: string, session: ClaudeSessionInfo) => {
      useWorkspace.getState().newTab({
        projectId,
        cwd: session.cwd,
        resumeClaude: session.id,
        // The hook (and so `--resume` tracking) does not run in WSL.
        ...(settings.defaultShell === 'wsl' ? { shell: 'powershell' as const } : {}),
      });
    },
    [settings.defaultShell],
  );

  const openClaude = useCallback(
    (projectId?: string | null) => {
      useWorkspace.getState().newTab({ ...(projectId === undefined ? {} : { projectId }), startupCommand: 'claude' });
      refocus();
    },
    [refocus],
  );

  const showTab = useCallback(
    (id: string) => {
      useWorkspace.getState().activate(id);
      refocus();
    },
    [refocus],
  );

  /** Ctrl+Shift+J: the next terminal where Claude waits for you or finished (owner decision 2026-12-06). */
  const jumpToAttention = useCallback(() => {
    const st = useWorkspace.getState();
    const queue = attentionQueue(useClaudeStatus.getState().byTab, new Set(st.tabs.map((t) => t.id)));
    const next = nextAttention(queue, st.activeTabId);
    if (next) {
      showTab(next);
    }
  }, [showTab]);

  const addProject = useCallback(async () => {
    const path = await window.nterm.dialog.pickFolder();
    if (path) {
      useWorkspace.getState().addProject(path);
      refocus();
    }
  }, [refocus]);

  const removeProject = useCallback((id: string) => {
    const st = useWorkspace.getState();
    const project = st.projects.find((p) => p.id === id);
    const count = tabsOf(st.tabs, id).length;
    if (!project) {
      return;
    }
    const msg =
      count > 0
        ? `Remove "${project.name}" from the sidebar and close its ${count} terminal(s)?\nThe folder itself is not deleted.`
        : `Remove "${project.name}" from the sidebar?\nThe folder itself is not deleted.`;
    void window.nterm.dialog.confirm(msg, { title: 'Remove project', okLabel: 'Remove' }).then((ok) => {
      if (ok) {
        useWorkspace.getState().removeProject(id);
      }
    });
  }, []);

  const removeGroup = useCallback((id: string) => {
    const st = useWorkspace.getState();
    const group = st.groups.find((g) => g.id === id);
    if (!group) {
      return;
    }
    const count = st.projects.filter((p) => p.groupId === id).length;
    if (count === 0) {
      st.removeGroup(id);
      return;
    }
    void window.nterm.dialog
      .confirm(`Delete the group "${group.name}"?\nIts ${count} project(s) stay in the sidebar.`, {
        title: 'Delete group',
        okLabel: 'Delete',
      })
      .then((ok) => {
        if (ok) {
          useWorkspace.getState().removeGroup(id);
        }
      });
  }, []);

  useEffect(() => {
    if (loaded) {
      setKeepOutput(settings.restoreOutput);
    }
  }, [loaded, settings.restoreOutput]);

  // The system-wide show/hide shortcut follows the setting.
  useEffect(() => {
    if (!loaded) {
      return;
    }
    window.nterm.app.setHotkey(settings.globalHotkey).then(
      () => setHotkeyError(undefined),
      (e: unknown) => setHotkeyError(String(e)),
    );
  }, [loaded, settings.globalHotkey]);

  // "Claude finished" marks are cleared once you look at that terminal.
  useEffect(() => {
    const markSeen = (): void => {
      const id = useWorkspace.getState().activeTabId;
      if (id && document.hasFocus()) {
        useClaudeStatus.getState().seen(id);
      }
    };
    markSeen();
    window.addEventListener('focus', markSeen);
    return () => window.removeEventListener('focus', markSeen);
  }, [ws.activeTabId]);

  // Clicking a Claude notification shows its terminal (main already brought the window forward).
  useEffect(
    () =>
      window.nterm.app.onNotificationClick((tabId) => {
        useWorkspace.getState().activate(tabId);
        refocus();
      }),
    [refocus],
  );

  /** Ctrl+= / Ctrl+- / Ctrl+0 and Ctrl+wheel (like Windows Terminal): the saved font size. */
  const zoom = useCallback(
    (delta: number) => {
      const current = useConfigStore.getState().config.settings.fontSize;
      const next = delta === 0 ? DEFAULT_SETTINGS.fontSize : Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, current + delta));
      if (next !== current) {
        updateSettings({ fontSize: next });
      }
    },
    [updateSettings],
  );

  const reopenTab = useCallback(() => {
    if (useWorkspace.getState().reopenClosedTab()) {
      refocus();
    }
  }, [refocus]);

  // Ctrl+wheel over a terminal changes the text size instead of scrolling.
  useEffect(() => {
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey || e.deltaY === 0 || !(e.target instanceof Element) || !e.target.closest('.xterm')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      zoom(e.deltaY < 0 ? 1 : -1);
    };
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    return () => window.removeEventListener('wheel', onWheel, { capture: true });
  }, [zoom]);

  // App shortcuts run in the capture phase so xterm never sees them.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.altKey || e.metaKey) {
        return;
      }
      // Works with the Thai layout too (see shortcutKey).
      const key = shortcutKey(e);
      const st = useWorkspace.getState();
      let handled = true;
      if (key === 't' && !e.shiftKey) {
        newTerminal();
      } else if (key === 't' && e.shiftKey) {
        reopenTab();
      } else if (key === '=') {
        zoom(1);
      } else if (key === '-' && !e.shiftKey) {
        // Ctrl+Shift+- is Ctrl+_ (undo in Claude Code's input): leave it to the terminal.
        zoom(-1);
      } else if (key === '0' && !e.shiftKey) {
        zoom(0);
      } else if (key === 'w' && !e.shiftKey) {
        if (st.activeTabId) {
          closeTab(st.activeTabId);
        }
      } else if (e.key === 'Tab') {
        st.cycle(e.shiftKey ? -1 : 1);
        refocus();
      } else if (key === 'l' && e.shiftKey) {
        openClaude();
      } else if (key === 'j' && e.shiftKey) {
        jumpToAttention();
      } else if (key === 'b' && !e.shiftKey) {
        st.toggleSidebar();
        refocus();
      } else if (key === ',' && !e.shiftKey) {
        setSettingsOpen(true);
      } else if (key === 'p' && !e.shiftKey) {
        // Taken from the terminal like VS Code's Quick Open (a shell's Ctrl+P history key is lost).
        setQuickOpen(true);
      } else if (key === '/' && e.shiftKey) {
        setShortcutsOpen(true);
      } else {
        handled = false;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeTab, newTerminal, openClaude, jumpToAttention, refocus, reopenTab, zoom]);

  if (!loaded || !ws.hydrated) {
    return null;
  }

  const status = ws.activeTabId ? statuses[ws.activeTabId] : undefined;
  const sidebarWidth = dragWidth ?? settings.sidebarWidth;
  const clampWidth = (w: number): number => Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, w)));
  const activeTab = ws.tabs.find((t) => t.id === ws.activeTabId);
  const groupTabs = tabsOf(ws.tabs, ws.activeProjectId);
  const activeProject = ws.projects.find((p) => p.id === ws.activeProjectId);

  return (
    <div
      className={`app${ws.sidebarVisible ? '' : ' sidebar-hidden'}${dragWidth !== undefined ? ' resizing' : ''}`}
      style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}
    >
      {ws.sidebarVisible && (
        <div
          className="sidebar-resizer"
          style={{ left: sidebarWidth - 3 }}
          title="Drag to resize · double-click to reset"
          onPointerDown={(e) => {
            if (e.button !== 0) {
              return;
            }
            e.preventDefault();
            // Listen on the window, not the thin handle: the pointer leaves it as soon as it moves.
            let last = clampWidth(e.clientX);
            setDragWidth(last);
            const onMove = (ev: PointerEvent): void => {
              last = clampWidth(ev.clientX);
              setDragWidth(last);
            };
            const finish = (save: boolean): void => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('blur', onCancel);
              if (save) {
                updateSettings({ sidebarWidth: last });
              }
              setDragWidth(undefined);
              refocus();
            };
            const onUp = (): void => finish(true);
            const onCancel = (): void => finish(true);
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('blur', onCancel);
          }}
          onDoubleClick={() => updateSettings({ sidebarWidth: SIDEBAR_DEFAULT_WIDTH })}
        />
      )}
      {ws.sidebarVisible && (
        <Sidebar
          groups={ws.groups}
          projects={ws.projects}
          peacock={ws.peacock}
          tabs={ws.tabs}
          activeTabId={ws.activeTabId}
          activeProjectId={ws.activeProjectId}
          onAddProject={() => void addProject()}
          onSelectProject={(id) => {
            ws.selectProject(id);
            refocus();
          }}
          onToggleCollapsed={ws.toggleCollapsed}
          onRenameProject={(id, name) => {
            ws.renameProject(id, name);
            refocus();
          }}
          onRemoveProject={removeProject}
          onPlaceProject={ws.placeProject}
          onAddGroup={() => ws.addGroup()}
          onRenameGroup={ws.renameGroup}
          onRemoveGroup={removeGroup}
          onToggleGroupCollapsed={ws.toggleGroupCollapsed}
          onMoveGroup={ws.moveGroup}
          onNewTerminal={newTerminal}
          onOpenClaude={openClaude}
          onActivateTab={(id) => {
            ws.activate(id);
            refocus();
          }}
          onCloseTab={closeTab}
          onRenameTab={ws.rename}
          onColorMenu={(kind, id, x, y) => setPicker({ kind, id, x, y })}
          onToggleFiles={ws.toggleFiles}
          onToggleGit={ws.toggleGit}
          onEditSnippets={(projectId) => setSnippetsFor({ projectId })}
          onClaudeSessions={setSessionsFor}
          onOpenDiff={(projectId, root, rel, staged) => {
            ws.openDiff(projectId, root, rel, staged);
            refocus();
          }}
          onOpenFile={(projectId, path) => {
            ws.openFile(projectId, path);
            refocus();
          }}
          onOpenClaudeDiff={(tabId, path, label) => {
            const tab = ws.tabs.find((t) => t.id === tabId);
            const session = useClaudeEdits.getState().tabSession[tabId];
            if (tab && session) {
              ws.openClaudeDiff(tab.projectId, session, path, label);
              refocus();
            }
          }}
          onReviewClaudeEdits={(tabId) => {
            ws.openClaudeReview(tabId);
            refocus();
          }}
          activeFilePath={activeTab?.kind === 'file' ? activeTab.filePath : undefined}
        />
      )}
      <div className="main-column">
        <div className="top-bar">
          <TabBar
            tabs={groupTabs}
            projects={ws.projects}
            peacock={ws.peacock}
            activeId={ws.activeTabId}
            progress={progress}
            onColorMenu={(id, x, y) => setPicker({ kind: 'tab', id, x, y })}
            onActivate={(id) => {
              ws.activate(id);
              refocus();
            }}
            onClose={closeTab}
            onMove={ws.moveTab}
            onRename={ws.rename}
            onNew={() => newTerminal()}
            onOpenClaude={() => openClaude()}
          />
          <ClaudeInbox
            tabs={ws.tabs}
            projects={ws.projects}
            byTab={claudeByTab}
            contextByTab={contextByTab}
            activeTabId={ws.activeTabId}
            onActivate={showTab}
            onClosed={refocus}
          />
          <AppMenu
            onSettings={() => setSettingsOpen(true)}
            onSnippets={() => setSnippetsFor({ projectId: null })}
            onShortcuts={() => setShortcutsOpen(true)}
            onAbout={() => setAboutOpen(true)}
            onClosed={refocus}
          />
        </div>
        <main className="terminal-area">
          {ws.tabs
            .filter((tab) => tab.started && tab.kind === 'file' && tab.filePath)
            .map((tab) => {
              const path = tab.filePath ?? '';
              const mimeType = imageMimeType(path);
              return mimeType ? (
                <ImageView key={tab.id} path={path} mimeType={mimeType} visible={tab.id === ws.activeTabId} />
              ) : (
                <FileView
                  key={tab.id}
                  path={path}
                  settings={settings}
                  visible={tab.id === ws.activeTabId}
                  focusToken={focusToken}
                  reveal={tab.reveal}
                  onDirty={(d) => ws.setDirty(tab.id, d)}
                />
              );
            })}
          {ws.tabs
            .filter((tab) => tab.started && tab.kind === 'diff' && tab.diff && tab.filePath)
            .map((tab) => {
              const project = ws.projects.find((p) => p.id === tab.projectId);
              return tab.diff && (project || tab.diff.claudeSession) ? (
                <DiffView
                  key={tab.id}
                  projectDir={project?.path ?? ''}
                  filePath={tab.filePath ?? ''}
                  relPath={tab.diff.relPath}
                  staged={tab.diff.staged}
                  claudeSession={tab.diff.claudeSession}
                  settings={settings}
                  visible={tab.id === ws.activeTabId}
                  focusToken={focusToken}
                />
              ) : null;
            })}
          {ws.tabs
            .filter((tab) => tab.started && tab.kind === 'diff' && tab.diff?.review)
            .map((tab) => (
              <ClaudeReview
                key={tab.id}
                terminalTabId={tab.diff?.review ?? ''}
                root={ws.projects.find((p) => p.id === tab.projectId)?.path}
                settings={settings}
                visible={tab.id === ws.activeTabId}
                onOpenFile={(path) => ws.openFile(tab.projectId, path)}
              />
            ))}
          {ws.tabs
            .filter((tab) => tab.started && tab.kind !== 'file' && tab.kind !== 'diff')
            .map((tab) => {
              const project = ws.projects.find((p) => p.id === tab.projectId);
              // Claude was still running here when the app closed: resume it (read only when the
              // shell starts).
              const resume = resumeCommand(tab, settings);
              return (
                <TerminalView
                  key={tab.id}
                  settings={settings}
                  cwd={tab.cwd === '' ? undefined : tab.cwd}
                  fallbackCwd={project?.path}
                  shell={tab.shell}
                  startupCommand={resume ?? tab.startupCommand}
                  keepId={tab.projectId ? tab.id : undefined}
                  visible={tab.id === ws.activeTabId}
                  focusToken={focusToken}
                  paste={paste?.tabId === tab.id ? paste : undefined}
                  onCommandFinished={(command, exitCode, durationMs) => notifyCommand(tab.id, command, exitCode, durationMs)}
                  onDevUrls={(urls) => useDevUrls.getState().set(tab.id, urls)}
                  onStatus={(s) => setStatuses((prev) => ({ ...prev, [tab.id]: s }))}
                  onProgress={(p) =>
                    setProgress((prev) => {
                      const cur = prev[tab.id];
                      if (p ? cur?.state === p.state && cur.value === p.value : !cur) {
                        return prev;
                      }
                      const next = { ...prev };
                      if (p) {
                        next[tab.id] = p;
                      } else {
                        delete next[tab.id];
                      }
                      return next;
                    })
                  }
                  onReady={(cwd, sessionId) => {
                    useClaudeEdits.getState().register(tab.id, sessionId);
                    if (resume) {
                      // Set again by the resumed session's SessionStart; a session that can no
                      // longer be resumed is then not tried on every restart.
                      ws.setClaudeSession(tab.id, undefined);
                    }
                    ws.setCwd(tab.id, cwd);
                    if (!tab.cwd) {
                      ws.setAutoTitle(tab.id, folderName(cwd));
                    }
                  }}
                  onCwd={(cwd) => {
                    ws.setCwd(tab.id, cwd);
                    ws.setAutoTitle(tab.id, folderName(cwd));
                  }}
                  onOpenFile={({ path, line, col }) => {
                    // The file's own project if it has one in the sidebar, else this terminal's.
                    const lower = path.toLowerCase();
                    const owner = ws.projects.find((p) => lower.startsWith(`${p.path.toLowerCase().replace(/[\\/]+$/, '')}\\`));
                    ws.openFile(owner?.id ?? tab.projectId, path, line ? { line, col } : undefined);
                    refocus();
                  }}
                  onTitle={(title) => {
                    if (isUsefulTitle(title)) {
                      ws.setAutoTitle(tab.id, stripStatusGlyph(title.trim()));
                    }
                  }}
                  onExit={(code) => {
                    // Like Windows Terminal's "graceful" close: clean exits close the tab; errors stay visible.
                    if (code === 0) {
                      closeTab(tab.id);
                    }
                  }}
                />
              );
            })}
          {!ws.activeTabId && (
            <div className="empty-state">
              <div className="empty-title">{activeProject ? activeProject.name : 'No terminal open'}</div>
              {activeProject && <div className="empty-path">{activeProject.path}</div>}
              <div className="empty-actions">
                <button onClick={() => newTerminal()}>
                  New terminal <kbd>Ctrl+T</kbd>
                </button>
                <button onClick={() => openClaude()}>
                  ✳ Open Claude here <kbd>Ctrl+Shift+L</kbd>
                </button>
                {!activeProject && <button onClick={() => void addProject()}>Add project folder…</button>}
              </div>
            </div>
          )}
        </main>
      </div>
      {picker?.kind === 'group' && (() => {
        const group = ws.groups.find((g) => g.id === picker.id);
        if (!group) {
          return null;
        }
        return (
          <ColorPicker
            x={picker.x}
            y={picker.y}
            title={`Group color: ${group.name}`}
            value={group.color}
            clearLabel="No color"
            clearDisabled={!group.color}
            onPick={(color) => {
              setPicker(undefined);
              refocus();
              ws.setGroupColor(group.id, color);
            }}
            onClose={closePicker}
          />
        );
      })()}
      {picker && picker.kind !== 'group' && (() => {
        const project = picker.kind === 'project' ? ws.projects.find((p) => p.id === picker.id) : undefined;
        const tab = picker.kind === 'tab' ? ws.tabs.find((x) => x.id === picker.id) : undefined;
        if (!project && !tab) {
          return null;
        }
        return (
          <ColorPicker
            x={picker.x}
            y={picker.y}
            title={project ? `Project color: ${project.name}` : `Terminal color: ${tab?.title ?? ''}`}
            note={project ? 'Saved as peacock.color in .vscode/settings.json' : undefined}
            value={project ? (project.color ?? ws.peacock[project.id]) : tab?.color}
            clearLabel={project ? 'No color' : tab?.projectId ? 'Use project color' : 'No color'}
            clearDisabled={project ? !(project.color ?? ws.peacock[project.id]) : !tab?.color}
            onPick={(color) => {
              setPicker(undefined);
              refocus();
              if (tab) {
                ws.setTabColor(tab.id, color);
                return;
              }
              if (!project) {
                return;
              }
              // Project color = Peacock color: write it to the project's .vscode/settings.json
              // (VS Code's Peacock picks the change up and recolors the window itself).
              void window.nterm.project
                .setPeacockColor(project.path, color ?? null)
                .then(() => {
                  ws.setProjectColor(project.id, undefined);
                  const next = { ...useWorkspace.getState().peacock };
                  if (color) {
                    next[project.id] = color.toUpperCase();
                  } else {
                    delete next[project.id];
                  }
                  ws.setPeacock(next);
                  void refreshPeacock();
                })
                .catch((e: unknown) => {
                  void window.nterm.dialog.alert(`Could not save the color to .vscode/settings.json:\n${String(e)}`);
                });
            }}
            onClose={closePicker}
          />
        );
      })()}
      {quickOpen && (
        <QuickOpen
          onClose={() => {
            setQuickOpen(false);
            refocus();
          }}
          onActivateTab={(id) => ws.activate(id)}
          onSelectProject={(id) => ws.selectProject(id)}
          onOpenFile={(projectId, path) => {
            ws.openFile(projectId, path);
          }}
          onPasteSnippet={(snippet) => {
            const tabId = useWorkspace.getState().activeTabId;
            if (tabId) {
              setPaste({ tabId, text: snippet.text, run: snippet.run === true });
            }
          }}
          onEditSnippets={(projectId) => setSnippetsFor({ projectId })}
          onResumeSession={resumeSession}
        />
      )}
      {sessionsFor &&
        (() => {
          const project = ws.projects.find((p) => p.id === sessionsFor);
          if (!project) {
            return null;
          }
          return (
            <ClaudeSessions
              project={project}
              onClose={() => {
                setSessionsFor(undefined);
                refocus();
              }}
              onActivateTab={(id) => ws.activate(id)}
              onResume={(s) => resumeSession(project.id, s)}
            />
          );
        })()}
      {snippetsFor &&
        (() => {
          const project = snippetsFor.projectId ? ws.projects.find((p) => p.id === snippetsFor.projectId) : undefined;
          const close = (): void => {
            setSnippetsFor(undefined);
            refocus();
          };
          if (snippetsFor.projectId && !project) {
            return null;
          }
          return project ? (
            <SnippetsDialog
              title={`Snippets: ${project.name}`}
              scope={`Only in the terminals of ${project.name}, listed before the snippets for all projects.`}
              snippets={project.snippets ?? []}
              onSave={(list) => ws.setProjectSnippets(project.id, list)}
              onClose={close}
            />
          ) : (
            <SnippetsDialog
              title="Snippets"
              scope="In every terminal (a project can add its own: right-click it → Snippets…)."
              snippets={useConfigStore.getState().config.snippets}
              onSave={(list) => useConfigStore.getState().setSnippets(list)}
              onClose={close}
            />
          );
        })()}
      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          hotkeyError={hotkeyError}
          onChange={updateSettings}
          onClose={() => {
            setSettingsOpen(false);
            refocus();
          }}
        />
      )}
      {shortcutsOpen && (
        <ShortcutsDialog
          hotkey={settings.globalHotkey}
          onClose={() => {
            setShortcutsOpen(false);
            refocus();
          }}
        />
      )}
      {aboutOpen && (
        <AboutDialog
          versions={versions}
          onClose={() => {
            setAboutOpen(false);
            refocus();
          }}
        />
      )}
      <footer className="status-bar">
        {(activeTab?.kind === 'file' || activeTab?.kind === 'diff') && (
          <span className="status-file" title={activeTab.filePath}>
            {activeTab.filePath ?? activeTab.title}
            {activeTab.dirty ? ' ● unsaved — Ctrl+S to save' : ''}
          </span>
        )}
        {activeTab?.kind !== 'file' && activeTab?.kind !== 'diff' && (
          <>
            <span title="Renderer actually in use">
              renderer: <b>{status?.renderer ?? '…'}</b>
            </span>
            <span>{status ? `${status.cols}×${status.rows}` : ''}</span>
            <span>xterm {__XTERM_VERSION__}</span>
            {versions && (
              <>
                <span>WebView2 {versions.webview2}</span>
                <span>
                  conpty: {status?.useConptyDll === undefined ? '…' : status.useConptyDll ? 'bundled dll' : 'Windows inbox'}
                </span>
                <span>Win build {versions.windowsBuild}</span>
              </>
            )}
            {status?.exited !== undefined && <span className="exited">exited ({status.exited})</span>}
          </>
        )}
      </footer>
    </div>
  );
}
