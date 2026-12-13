/**
 * Every keyboard shortcut, in one place: the Keyboard Shortcuts dialog lists these and tooltips
 * and menu hints use KEYS, so the help never drifts from what the buttons say. The handlers live
 * where the keys are caught (App.tsx, TerminalView.tsx, TerminalFind.tsx, ...).
 */
export const KEYS = {
  newTerminal: 'Ctrl+T',
  closeTab: 'Ctrl+W',
  reopenTab: 'Ctrl+Shift+T',
  zoomIn: 'Ctrl+=',
  zoomOut: 'Ctrl+-',
  zoomReset: 'Ctrl+0',
  nextTab: 'Ctrl+Tab',
  prevTab: 'Ctrl+Shift+Tab',
  openClaude: 'Ctrl+Shift+L',
  nextAttention: 'Ctrl+Shift+J',
  toggleSidebar: 'Ctrl+B',
  quickOpen: 'Ctrl+P',
  settings: 'Ctrl+,',
  shortcuts: 'Ctrl+Shift+/',
  find: 'Ctrl+F',
  quickSelect: 'Ctrl+Shift+Space',
  copy: 'Ctrl+Shift+C',
  paste: 'Ctrl+Shift+V',
  prevCommand: 'Ctrl+↑',
  nextCommand: 'Ctrl+↓',
  save: 'Ctrl+S',
  commit: 'Ctrl+Enter',
} as const;

export interface Shortcut {
  /** One or more key combinations, e.g. ['Ctrl+Tab'] or ['↑', '↓']. */
  keys: string[];
  action: string;
  note?: string;
}

export interface ShortcutGroup {
  title: string;
  items: Shortcut[];
}

/** The dialog's content. `hotkey` is the show/hide shortcut chosen in Settings ('' = off). */
export function shortcutGroups(hotkey: string): ShortcutGroup[] {
  return [
    {
      title: 'Tabs and terminals',
      items: [
        { keys: [KEYS.newTerminal], action: 'New terminal in the current project' },
        { keys: [KEYS.closeTab], action: 'Close tab' },
        {
          keys: [KEYS.reopenTab],
          action: 'Reopen the last closed tab',
          note: 'A new shell in the same folder; resumes Claude if it was running there',
        },
        { keys: [KEYS.nextTab, KEYS.prevTab], action: 'Next / previous tab' },
        { keys: [KEYS.toggleSidebar], action: 'Show / hide the sidebar' },
        { keys: [KEYS.zoomIn, KEYS.zoomOut], action: 'Bigger / smaller text', note: 'Also Ctrl+mouse wheel over a terminal; saved as the font size' },
        { keys: [KEYS.zoomReset], action: 'Default text size' },
      ],
    },
    {
      title: 'Claude Code',
      items: [
        { keys: [KEYS.openClaude], action: 'Open Claude here', note: 'A new terminal in the project folder that runs claude' },
        {
          keys: [KEYS.nextAttention],
          action: 'Next terminal that needs you',
          note: 'Waiting for you first (longest first), then finished; press again for the one after',
        },
      ],
    },
    {
      title: 'Go to',
      items: [
        { keys: [KEYS.quickOpen], action: 'Quick Open: a terminal, project or file' },
        { keys: [KEYS.settings], action: 'Settings' },
        { keys: [KEYS.shortcuts], action: 'Keyboard shortcuts (this list)' },
      ],
    },
    {
      title: 'In a terminal',
      items: [
        { keys: [KEYS.copy], action: 'Copy' },
        { keys: ['Ctrl+C'], action: 'Copy the selection', note: 'With nothing selected it interrupts the program, as usual' },
        { keys: ['Ctrl+V', KEYS.paste], action: 'Paste', note: 'Shift+Insert works too (PowerShell)' },
        { keys: ['Right-click'], action: 'Copy the selection, or paste when nothing is selected' },
        { keys: [KEYS.find], action: 'Find' },
        { keys: [KEYS.prevCommand, KEYS.nextCommand], action: 'Previous / next command', note: 'At a prompt; while a program runs the keys go to it' },
        { keys: ['Ctrl+click'], action: 'Open a file path or link in the output' },
        {
          keys: [KEYS.quickSelect],
          action: 'Quick Select: label the links, paths, hashes and numbers on screen',
          note: 'Type a label to copy it, Shift+label to paste it into the terminal; Esc cancels',
        },
      ],
    },
    {
      title: 'Find (in a terminal)',
      items: [
        { keys: ['Enter', 'Shift+Enter'], action: 'Previous / next match' },
        { keys: ['Alt+C', 'Alt+W', 'Alt+R'], action: 'Match case / whole word / regex' },
        { keys: ['Esc'], action: 'Close find' },
      ],
    },
    {
      title: 'Files and git',
      items: [
        { keys: [KEYS.save], action: 'Save the open file' },
        { keys: [KEYS.commit], action: 'Commit (in the commit message box)' },
      ],
    },
    {
      title: 'Quick Open',
      items: [
        { keys: ['↑', '↓'], action: 'Move', note: 'Ctrl+N also moves down; PageUp / PageDown jump' },
        { keys: ['Enter'], action: 'Open' },
        { keys: ['>'], action: 'Snippets: paste text into the terminal you are in', note: 'Typed first; edit them in ☰ → Snippets… or a project’s right-click menu' },
        { keys: ['@'], action: 'Claude sessions of every project: resume one in a new terminal', note: 'Typed first; a session already open goes to its terminal' },
        { keys: ['Esc'], action: 'Close' },
      ],
    },
    {
      title: 'Anywhere in Windows',
      items: [
        hotkey
          ? { keys: [hotkey], action: 'Show / hide s-terminal', note: 'Change it in Settings → Window' }
          : { keys: [], action: 'Show / hide s-terminal', note: 'Off; turn it on in Settings → Window' },
      ],
    },
    {
      title: 'Mouse',
      items: [
        { keys: ['Double-click'], action: 'Rename a tab, project or group' },
        { keys: ['Drag a tab'], action: 'Reorder the tabs' },
        { keys: ['Right-click'], action: 'Menu of a tab, project, group, file or changed file' },
        { keys: ['Drag'], action: 'Files from the file tree or Explorer onto a terminal type their paths' },
        { keys: ['Click'], action: 'The command header at the top of a terminal scrolls to that command' },
        { keys: ['Click'], action: 'A dev server link under a terminal in the sidebar opens it in the browser' },
      ],
    },
  ];
}
