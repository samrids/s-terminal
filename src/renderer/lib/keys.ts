/** Physical key codes of the punctuation our shortcuts use. */
const CODE_KEYS: Record<string, string> = {
  Comma: ',',
  Slash: '/',
  Period: '.',
  // Zoom: Shift+= ('+') counts as '='; the numpad's + and - too.
  Equal: '=',
  Minus: '-',
  Digit0: '0',
  NumpadAdd: '=',
  NumpadSubtract: '-',
};

/**
 * The key of a shortcut, lower-cased, that also works with a non-Latin keyboard layout.
 * With the Thai layout on, Ctrl+T reports `key` "ะ", so a shortcut that compared `key` with "t"
 * did nothing. A Latin letter is taken from `key` (so AZERTY etc. keep their letters); anything
 * else falls back to the key's position (`code`), which is what the shortcut means on a US
 * keyboard. CodeMirror's keymap (Ctrl+S) does the same on its own.
 */
export function shortcutKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string {
  const key = e.key.toLowerCase();
  if (/^[a-z]$/.test(key)) {
    return key;
  }
  if (/^Key[A-Z]$/.test(e.code)) {
    return e.code.slice(3).toLowerCase();
  }
  return CODE_KEYS[e.code] ?? key;
}
