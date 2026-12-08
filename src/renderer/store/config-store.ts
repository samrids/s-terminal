import { create } from 'zustand';
import { DEFAULT_CONFIG } from '../../shared/types';
import type { AppConfig, AppSettings, Snippet } from '../../shared/types';
import { cleanSnippets } from '../lib/snippets';
import { useWorkspace } from './workspace-store';

interface ConfigState {
  loaded: boolean;
  /** Config as loaded at startup; projects/tabs live in the workspace store afterwards. */
  config: AppConfig;
  load(): Promise<void>;
  updateSettings(patch: Partial<AppSettings>): void;
  /** The global snippets (a project's own are on the project, in the workspace store). */
  setSnippets(snippets: Snippet[]): void;
}

export const useConfigStore = create<ConfigState>((set, get) => ({
  loaded: false,
  config: DEFAULT_CONFIG,
  async load() {
    const config = await window.nterm.config.load();
    set({ config, loaded: true });
  },
  updateSettings(patch) {
    const prev = get().config;
    set({ config: { ...prev, settings: { ...prev.settings, ...patch } } });
    if (patch.defaultShell) {
      // New terminals take their shell from the workspace store.
      useWorkspace.setState({ defaultShell: patch.defaultShell });
    }
    persistNow();
  },
  setSnippets(snippets) {
    set({ config: { ...get().config, snippets: cleanSnippets(snippets) } });
    persistNow();
  },
}));

/** Send the full current config (settings + workspace) to main, which debounces the disk write. */
export function persistNow(): void {
  const { config } = useConfigStore.getState();
  const ws = useWorkspace.getState();
  const full: AppConfig = ws.hydrated ? { ...config, ...ws.toPersisted() } : config;
  if (full.activeTabId === undefined) {
    delete full.activeTabId;
  }
  void window.nterm.config.save(full);
}
