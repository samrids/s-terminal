import { create } from 'zustand';

/** Dev server links per terminal tab (lib/dev-ports.ts), shown under the tab's sidebar row. */
interface DevUrlsState {
  byTab: Record<string, string[]>;
  set(tabId: string, urls: string[]): void;
  remove(tabId: string): void;
}

export const useDevUrls = create<DevUrlsState>((set) => ({
  byTab: {},
  set(tabId, urls) {
    set((s) => {
      if (urls.length === 0) {
        if (!s.byTab[tabId]) {
          return s;
        }
        const byTab = { ...s.byTab };
        delete byTab[tabId];
        return { byTab };
      }
      return { byTab: { ...s.byTab, [tabId]: urls } };
    });
  },
  remove(tabId) {
    useDevUrls.getState().set(tabId, []);
  },
}));
