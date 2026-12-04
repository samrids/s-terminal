import { EditorView } from '@codemirror/view';

/** Shared look for file and diff editors: terminal background, font from settings via CSS vars. */
export const editorTheme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: '#181818' },
    '.cm-scroller': { fontFamily: 'var(--editor-font)', fontSize: 'var(--editor-font-size)', lineHeight: '1.5' },
    '.cm-gutters': { backgroundColor: '#181818', borderRight: '1px solid #2b2b2b' },
    '.cm-activeLine': { backgroundColor: '#ffffff08' },
    '.cm-activeLineGutter': { backgroundColor: '#ffffff08' },
  },
  { dark: true },
);
