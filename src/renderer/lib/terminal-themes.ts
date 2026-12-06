import type { ISearchOptions } from '@xterm/addon-search';
import type { ITheme } from '@xterm/xterm';
import type { TerminalThemeId } from '../../shared/types';

/**
 * Terminal color schemes (owner decision 2026-12-06): colors only, so Thai rendering (cell widths
 * from Unicode 11) is not affected. Built in, no importing (a theme marketplace is a non-goal).
 * Claude Code draws most of its UI in its own RGB colors; these change the 16 ANSI colors that
 * shells, git, ls etc. use, plus background, foreground, cursor and selection.
 */
export interface TerminalScheme {
  id: TerminalThemeId;
  name: string;
  theme: ITheme;
}

/** VS Code's default terminal ANSI colors (terminalColorRegistry). */
const VSCODE_ANSI = {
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
} as const;

export const TERMINAL_SCHEMES: readonly TerminalScheme[] = [
  {
    id: 'dark-modern',
    name: 'Dark Modern (VS Code)',
    theme: { background: '#181818', foreground: '#cccccc', cursor: '#cccccc', selectionBackground: '#264f78', ...VSCODE_ANSI },
  },
  {
    id: 'dark-plus',
    name: 'Dark+ (VS Code)',
    theme: { background: '#1e1e1e', foreground: '#cccccc', cursor: '#cccccc', selectionBackground: '#264f78', ...VSCODE_ANSI },
  },
  {
    id: 'campbell',
    name: 'Campbell (Windows Terminal)',
    theme: {
      background: '#0c0c0c',
      foreground: '#cccccc',
      cursor: '#ffffff',
      selectionBackground: '#ffffff40',
      black: '#0c0c0c',
      red: '#c50f1f',
      green: '#13a10e',
      yellow: '#c19c00',
      blue: '#0037da',
      magenta: '#881798',
      cyan: '#3a96dd',
      white: '#cccccc',
      brightBlack: '#767676',
      brightRed: '#e74856',
      brightGreen: '#16c60c',
      brightYellow: '#f9f1a5',
      brightBlue: '#3b78ff',
      brightMagenta: '#b4009e',
      brightCyan: '#61d6d6',
      brightWhite: '#f2f2f2',
    },
  },
  {
    id: 'one-half-dark',
    name: 'One Half Dark',
    theme: {
      background: '#282c34',
      foreground: '#dcdfe4',
      cursor: '#ffffff',
      selectionBackground: '#ffffff40',
      black: '#282c34',
      red: '#e06c75',
      green: '#98c379',
      yellow: '#e5c07b',
      blue: '#61afef',
      magenta: '#c678dd',
      cyan: '#56b6c2',
      white: '#dcdfe4',
      brightBlack: '#5a6374',
      brightRed: '#e06c75',
      brightGreen: '#98c379',
      brightYellow: '#e5c07b',
      brightBlue: '#61afef',
      brightMagenta: '#c678dd',
      brightCyan: '#56b6c2',
      brightWhite: '#dcdfe4',
    },
  },
  {
    id: 'solarized-dark',
    name: 'Solarized Dark',
    theme: {
      background: '#002b36',
      foreground: '#839496',
      cursor: '#93a1a1',
      selectionBackground: '#073642',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      // Solarized's own 16-color map puts base03 (= the background) here, which makes PowerShell's
      // DarkGray text invisible; base01 keeps it readable.
      brightBlack: '#586e75',
      brightRed: '#cb4b16',
      brightGreen: '#586e75',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3',
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    theme: {
      background: '#282a36',
      foreground: '#f8f8f2',
      cursor: '#f8f8f2',
      selectionBackground: '#44475a',
      black: '#21222c',
      red: '#ff5555',
      green: '#50fa7b',
      yellow: '#f1fa8c',
      blue: '#bd93f9',
      magenta: '#ff79c6',
      cyan: '#8be9fd',
      white: '#f8f8f2',
      brightBlack: '#6272a4',
      brightRed: '#ff6e6e',
      brightGreen: '#69ff94',
      brightYellow: '#ffffa5',
      brightBlue: '#d6acff',
      brightMagenta: '#ff92df',
      brightCyan: '#a4ffff',
      brightWhite: '#ffffff',
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    theme: {
      background: '#1a1b26',
      foreground: '#c0caf5',
      cursor: '#c0caf5',
      selectionBackground: '#33467c',
      black: '#15161e',
      red: '#f7768e',
      green: '#9ece6a',
      yellow: '#e0af68',
      blue: '#7aa2f7',
      magenta: '#bb9af7',
      cyan: '#7dcfff',
      white: '#a9b1d6',
      brightBlack: '#414868',
      brightRed: '#f7768e',
      brightGreen: '#9ece6a',
      brightYellow: '#e0af68',
      brightBlue: '#7aa2f7',
      brightMagenta: '#bb9af7',
      brightCyan: '#7dcfff',
      brightWhite: '#c0caf5',
    },
  },
];

export function terminalScheme(id: string): TerminalScheme {
  return TERMINAL_SCHEMES.find((s) => s.id === id) ?? TERMINAL_SCHEMES[0];
}

function hex(n: number): string {
  return Math.round(n).toString(16).padStart(2, '0');
}

/** `color` drawn over `background` at `alpha` (0..1), as #rrggbb. */
function blend(color: string, alpha: number, background: string): string {
  const c = (s: string, i: number): number => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => hex(c(color, i) * alpha + c(background, i) * (1 - alpha))).join('')}`;
}

/**
 * Find highlights: VS Code Dark Modern's find colors. The addon needs opaque #RRGGBB backgrounds,
 * so editor.findMatchHighlightBackground (#EA5C0055) is blended onto the terminal's background.
 */
export function searchDecorations(background: string | undefined): NonNullable<ISearchOptions['decorations']> {
  const bg = /^#[0-9a-f]{6}$/i.test(background ?? '') ? (background as string) : '#181818';
  return {
    matchBackground: blend('#ea5c00', 0x55 / 255, bg),
    matchOverviewRuler: '#d18616',
    activeMatchBackground: '#9e6a03',
    activeMatchColorOverviewRuler: '#a0a0a0',
  };
}
