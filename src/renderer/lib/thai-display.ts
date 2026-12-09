/**
 * Thai SARA AM (ำ, U+0E33) drawn readably in xterm.
 *
 * xterm draws every cell on its own, so in `น้ำ` the tone mark (in the consonant's cell) and ำ
 * (the next cell) are never shaped together: the font cannot lift the tone mark above ำ's
 * NIKHAHIT, the two collide, and `rescaleOverlappingGlyphs` squeezes the wide ำ into its cell.
 * Fonts shape ำ as NIKHAHIT (ํ, U+0E4D) + SARA AA (า, U+0E32) with the NIKHAHIT before the tone
 * mark, so the output is written that way: the NIKHAHIT joins the consonant's cell (where the
 * font stacks the tone mark on it) and า gets the next cell at full size.
 *
 * Cell widths do not change (ำ = 1; ํ = 0 + า = 1, Unicode 11), so Claude Code's width
 * calculation and the cursor still match. Text read back out of the buffer (copy, find, copy
 * output, titles, command lines) goes through `fromDisplay`. A ำ whose consonant arrived in an
 * earlier chunk of output is left as it is. See docs/thai-test-results.md (2026-12-09).
 */

/** Consonant, optional tone mark (่ ้ ๊ ๋), SARA AM. */
const SARA_AM = /([\u0E01-\u0E2E])([\u0E48-\u0E4B]?)\u0E33/g;
/** NIKHAHIT, optional tone mark, SARA AA: what `toDisplay` writes. */
const DECOMPOSED = /\u0E4D([\u0E48-\u0E4B]?)\u0E32/g;

/** Text as written to the terminal. */
export function toDisplay(text: string): string {
  return text.includes('\u0E33') ? text.replace(SARA_AM, '$1\u0E4D$2\u0E32') : text;
}

/** Text read back from the terminal, with ำ restored. */
export function fromDisplay(text: string): string {
  return text.includes('\u0E4D') ? text.replace(DECOMPOSED, '$1\u0E33') : text;
}
