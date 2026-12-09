import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { ISearchOptions, SearchAddon } from '@xterm/addon-search';
import { searchDecorations } from '../lib/terminal-themes';
import { shortcutKey } from '../lib/keys';
import { fromDisplay, toDisplay } from '../lib/thai-display';

interface Props {
  term: Terminal;
  search: SearchAddon;
  /** Bumped on every Ctrl+F: focus the input again (and take the selection as the query). */
  focusToken: number;
  onClose: () => void;
}

interface Results {
  /** -1 when there are more matches than the highlight limit. */
  index: number;
  count: number;
}

function isValidRegex(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

/**
 * Find widget for one terminal (like VS Code's TerminalFindWidget): Enter searches up (older
 * output), Shift+Enter down, Escape closes; Alt+C / Alt+W / Alt+R toggle the options.
 */
export function TerminalFind({ term, search, focusToken, onClose }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [results, setResults] = useState<Results | undefined>(undefined);

  const invalid = regex && query !== '' && !isValidRegex(query);

  useEffect(() => {
    const d = search.onDidChangeResults((e) => setResults({ index: e.resultIndex, count: e.resultCount }));
    return () => d.dispose();
  }, [search]);

  // Like VS Code, a single-line selection in the terminal becomes the query.
  useEffect(() => {
    const selection = term.hasSelection() ? fromDisplay(term.getSelection()) : '';
    let raf = requestAnimationFrame(() => {
      if (selection !== '' && !selection.includes('\n')) {
        setQuery(selection);
      }
      // Select on the next frame, once the input shows the new query.
      raf = requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusToken, term]);

  const find = useCallback(
    (previous: boolean, incremental: boolean): void => {
      if (query === '' || invalid) {
        search.clearDecorations();
        return;
      }
      const options: ISearchOptions = { caseSensitive, wholeWord, regex, incremental, decorations: searchDecorations(term.options.theme?.background) };
      // The buffer holds ำ as written by toDisplay, so the query is written the same way.
      const q = regex ? query : toDisplay(query);
      if (previous) {
        search.findPrevious(q, options);
      } else {
        search.findNext(q, options);
      }
    },
    [search, term, query, invalid, caseSensitive, wholeWord, regex],
  );

  // Search as you type, from the bottom (newest output) up, like VS Code.
  useEffect(() => {
    find(true, true);
  }, [find]);

  const close = (): void => {
    search.clearDecorations();
    onClose();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    const key = shortcutKey(e);
    let handled = true;
    if (e.key === 'Enter') {
      find(!e.shiftKey, false);
    } else if (e.key === 'Escape') {
      close();
    } else if (e.ctrlKey && !e.altKey && !e.shiftKey && key === 'f') {
      inputRef.current?.select();
    } else if (e.altKey && !e.ctrlKey && key === 'c') {
      setCaseSensitive((v) => !v);
    } else if (e.altKey && !e.ctrlKey && key === 'w') {
      setWholeWord((v) => !v);
    } else if (e.altKey && !e.ctrlKey && key === 'r') {
      setRegex((v) => !v);
    } else {
      handled = false;
    }
    if (handled) {
      e.preventDefault();
    }
  };

  let label = '';
  if (invalid) {
    label = 'Invalid regex';
  } else if (query !== '') {
    if (!results || results.count === 0) {
      label = 'No results';
    } else if (results.index >= 0) {
      label = `${results.index + 1} of ${results.count}`;
    } else {
      label = `${results.count}+ results`;
    }
  }
  const noResults = invalid || (query !== '' && (!results || results.count === 0));
  const toggle = (active: boolean): string => `terminal-find-toggle${active ? ' active' : ''}`;

  return (
    <div className="terminal-find" onMouseDown={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        className={`terminal-find-input${invalid ? ' invalid' : ''}`}
        placeholder="Find"
        spellCheck={false}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => search.clearActiveDecoration()}
      />
      <button type="button" className={toggle(caseSensitive)} title="Match Case (Alt+C)" onClick={() => setCaseSensitive((v) => !v)}>
        Aa
      </button>
      <button type="button" className={toggle(wholeWord)} title="Match Whole Word (Alt+W)" onClick={() => setWholeWord((v) => !v)}>
        <u>ab</u>
      </button>
      <button type="button" className={toggle(regex)} title="Use Regular Expression (Alt+R)" onClick={() => setRegex((v) => !v)}>
        .*
      </button>
      <span className={`terminal-find-count${noResults ? ' none' : ''}`}>{label}</span>
      <button type="button" className="icon-btn" title="Previous Match (Enter)" disabled={query === ''} onClick={() => find(true, false)}>
        ↑
      </button>
      <button type="button" className="icon-btn" title="Next Match (Shift+Enter)" disabled={query === ''} onClick={() => find(false, false)}>
        ↓
      </button>
      <button type="button" className="icon-btn" title="Close (Escape)" onClick={close}>
        ×
      </button>
    </div>
  );
}
