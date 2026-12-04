import type { NTermApi } from '../shared/api';

declare global {
  /** Injected by vite.config.ts. */
  const __XTERM_VERSION__: string;
  interface Window {
    readonly nterm: NTermApi;
  }
}

export {};
