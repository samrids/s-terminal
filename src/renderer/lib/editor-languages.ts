import type { Extension } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { yaml } from '@codemirror/lang-yaml';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { python } from '@codemirror/lang-python';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { toml } from '@codemirror/legacy-modes/mode/toml';

/** Syntax highlighting by file name. Unknown types get plain text. */
export function languageFor(fileName: string): Extension {
  const name = fileName.toLowerCase();
  // .env, .env.local, .env.production, ... and other key=value files
  if (name === '.env' || name.startsWith('.env.') || /\.(env|properties|ini|cfg|conf)$/.test(name)) {
    return StreamLanguage.define(properties);
  }
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return javascript({ jsx: true });
    case 'ts':
    case 'mts':
    case 'cts':
      return javascript({ typescript: true });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'json':
    case 'jsonc':
      return json();
    case 'md':
    case 'markdown':
      return markdown();
    case 'yml':
    case 'yaml':
      return yaml();
    case 'css':
      return css();
    case 'html':
    case 'htm':
      return html();
    case 'py':
      return python();
    case 'sh':
    case 'bash':
    case 'zsh':
      return StreamLanguage.define(shell);
    case 'ps1':
    case 'psm1':
      return StreamLanguage.define(powerShell);
    case 'toml':
      return StreamLanguage.define(toml);
    default:
      return [];
  }
}
