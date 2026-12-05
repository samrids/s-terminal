/*---------------------------------------------------------------------------------------------
 *  Portions Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See THIRD_PARTY_NOTICES.md.
 *
 *  Terminal options, unicode setup, WebGL enable/fallback/context-loss handling, and the
 *  process-ready hooks (windowsPty, DA1 response, reflowCursorLine) are adapted from VS Code
 *  (tag 1.148.0):
 *    src/vs/workbench/contrib/terminal/browser/xterm/xtermTerminal.ts
 *    src/vs/workbench/contrib/terminal/browser/terminalInstance.ts
 *
 *  This is the ONLY place xterm is configured. Do not change values away from VS Code's without
 *  a failing test recorded in docs/thai-test-results.md.
 *--------------------------------------------------------------------------------------------*/

import { Terminal } from '@xterm/xterm';
import type { IDisposable, ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import type { ISearchOptions } from '@xterm/addon-search';
import { SerializeAddon } from '@xterm/addon-serialize';
import '@xterm/xterm/css/xterm.css';
import type { AppSettings, WindowsPtyInfo } from '../../shared/types';
import { ensureCanvasFontLeadingWhitespaceFix } from './terminal-font-rendering';

export type ActiveRenderer = 'webgl' | 'dom';

/** VS Code: terminal.integrated.unicodeVersion default. */
const UNICODE_VERSION = '11';

/** VS Code default terminal ANSI colors (terminalColorRegistry) on a Dark Modern background. */
const THEME: ITheme = {
  background: '#181818',
  foreground: '#cccccc',
  cursor: '#cccccc',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5',
};

/**
 * Find highlights: VS Code Dark Modern find colors. The addon needs opaque #RRGGBB backgrounds, so
 * editor.findMatchHighlightBackground (#EA5C0055) is pre-blended onto the terminal background.
 */
export const SEARCH_DECORATIONS: NonNullable<ISearchOptions['decorations']> = {
  matchBackground: '#5e2f10',
  matchOverviewRuler: '#d18616',
  activeMatchBackground: '#9e6a03',
  activeMatchColorOverviewRuler: '#a0a0a0',
};

/**
 * Mirrors XtermTerminal._suggestedRendererType: once WebGL fails, later terminals in 'auto' mode
 * go straight to the DOM renderer.
 */
let suggestedRendererType: 'dom' | undefined;

export interface XtermHandle {
  readonly term: Terminal;
  readonly fit: FitAddon;
  readonly search: SearchAddon;
  /** Kept-output snapshots (lib/terminal-output.ts), like VS Code's persistent sessions. */
  readonly serialize: SerializeAddon;
  open(container: HTMLElement): void;
  /** Call once the PTY has been spawned (VS Code: onProcessReady). */
  onProcessReady(windowsPty: WindowsPtyInfo | undefined, useConptyDll: boolean, writeToPty: (data: string) => void): void;
  readonly activeRenderer: ActiveRenderer;
  onRendererChange(cb: (r: ActiveRenderer) => void): IDisposable;
  /** Apply changed settings live (VS Code updateConfig()); the PTY keeps running. */
  updateSettings(settings: AppSettings): void;
  dispose(): void;
}

export function createXterm(initialSettings: AppSettings): XtermHandle {
  let settings = initialSettings;
  const term = new Terminal({
    allowProposedApi: true,
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    // VS Code defaults (terminalConfiguration.ts / terminal.ts)
    fontWeight: 'normal',
    fontWeightBold: 'bold',
    letterSpacing: 0,
    drawBoldTextInBrightColors: true,
    minimumContrastRatio: 4.5,
    tabStopWidth: 8,
    cursorBlink: false,
    cursorStyle: 'block',
    cursorInactiveStyle: 'outline',
    cursorWidth: 1,
    fastScrollSensitivity: 5,
    scrollSensitivity: 1,
    scrollOnEraseInDisplay: true,
    rescaleOverlappingGlyphs: true,
    ignoreBracketedPasteMode: false,
    vtExtensions: {
      kittyKeyboard: true,
      win32InputMode: false,
    },
    allowTransparency: false,
    windowOptions: {
      getWinSizePixels: true,
      getCellSizePixels: true,
      getWinSizeChars: true,
    },
    // AGENTS.md: 10000 (VS Code default is 1000; this does not affect rendering).
    scrollback: 10000,
    theme: THEME,
  });

  // VS Code _updateUnicodeVersion(): load Unicode11Addon, then activate '11'.
  const unicode11 = new Unicode11Addon();
  term.loadAddon(unicode11);
  if (term.unicode.activeVersion !== UNICODE_VERSION) {
    term.unicode.activeVersion = UNICODE_VERSION;
  }

  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri, '_blank')));
  // VS Code terminal.integrated find: highlights are capped at 1000 matches.
  const search = new SearchAddon({ highlightLimit: 1000 });
  term.loadAddon(search);
  const serialize = new SerializeAddon();
  term.loadAddon(serialize);

  let webglAddon: WebglAddon | undefined;
  let contextLossListener: IDisposable | undefined;
  let active: ActiveRenderer = 'dom';
  const rendererListeners = new Set<(r: ActiveRenderer) => void>();
  const processDisposables: IDisposable[] = [];

  const setActive = (r: ActiveRenderer): void => {
    active = r;
    for (const cb of rendererListeners) {
      cb(r);
    }
  };

  // WebGL cell dimensions differ from the DOM renderer's, so refit after switching.
  const refreshDimensions = (): void => {
    if (term.element?.isConnected && term.element.clientWidth > 0) {
      try {
        fit.fit();
      } catch {
        // Not laid out yet.
      }
    }
  };

  const disposeOfWebglRenderer = (): void => {
    contextLossListener?.dispose();
    contextLossListener = undefined;
    if (!webglAddon) {
      return;
    }
    try {
      webglAddon.dispose();
    } catch {
      // ignore
    }
    webglAddon = undefined;
    setActive('dom');
    refreshDimensions();
  };

  const enableWebglRenderer = (): void => {
    if (!term.element || webglAddon) {
      return;
    }
    // VS Code default terminal.integrated.customGlyphs = true
    const addon = new WebglAddon({ customGlyphs: true });
    ensureCanvasFontLeadingWhitespaceFix(window);
    try {
      term.loadAddon(addon);
      webglAddon = addon;
      contextLossListener = addon.onContextLoss(() => {
        console.info('WebGL lost context, disposing of webgl renderer');
        disposeOfWebglRenderer();
      });
      setActive('webgl');
      refreshDimensions();
    } catch (e) {
      console.warn('WebGL could not be loaded. Falling back to the DOM renderer', e);
      suggestedRendererType = 'dom';
      webglAddon = addon;
      disposeOfWebglRenderer();
    }
  };

  // VS Code _shouldLoadWebgl()
  const shouldLoadWebgl = (): boolean =>
    (settings.renderer === 'auto' && suggestedRendererType === undefined) || settings.renderer === 'webgl';

  return {
    term,
    fit,
    search,
    serialize,
    get activeRenderer() {
      return active;
    },
    open(container) {
      term.open(container);
      if (shouldLoadWebgl()) {
        enableWebglRenderer();
      }
    },
    onProcessReady(windowsPty, useConptyDll, writeToPty) {
      // Respond to DA1 with basic conformance. Required to avoid a long delay in conpty 1.22+
      // where it waits for the response.
      if (windowsPty?.backend === 'conpty') {
        processDisposables.push(
          term.parser.registerCsiHandler({ final: 'c' }, (params) => {
            if (params.length === 0 || (params.length === 1 && params[0] === 0)) {
              writeToPty('\x1b[?61;4c');
              return true;
            }
            return false;
          }),
        );
      }
      term.options.windowsPty = windowsPty;
      // Enable reflow cursor to avoid prompt loss (microsoft/vscode#274372).
      term.options.reflowCursorLine = windowsPty?.backend === 'conpty' && useConptyDll;
    },
    updateSettings(next) {
      settings = next;
      const o = term.options;
      if (o.fontFamily !== next.fontFamily) {
        o.fontFamily = next.fontFamily;
      }
      if (o.fontSize !== next.fontSize) {
        o.fontSize = next.fontSize;
      }
      if (o.lineHeight !== next.lineHeight) {
        o.lineHeight = next.lineHeight;
      }
      if (term.element) {
        if (shouldLoadWebgl()) {
          enableWebglRenderer();
        } else {
          disposeOfWebglRenderer();
        }
      }
      refreshDimensions();
    },
    onRendererChange(cb) {
      rendererListeners.add(cb);
      return { dispose: () => rendererListeners.delete(cb) };
    },
    dispose() {
      for (const d of processDisposables) {
        d.dispose();
      }
      rendererListeners.clear();
      disposeOfWebglRenderer();
      term.dispose();
    },
  };
}
