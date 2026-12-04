/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See THIRD_PARTY_NOTICES.md.
 *
 *  Copied from VS Code src/vs/workbench/contrib/terminal/browser/xterm/terminalFontRendering.ts
 *  (tag 1.148.0): ensureCanvasFontLeadingWhitespaceFix only.
 *--------------------------------------------------------------------------------------------*/

const leadingCssWhitespace = /^[ \t\r\n\f]+/;
const patchedCanvasRealms = new WeakSet<Window>();
let needsCanvasFontTrim: boolean | undefined;

/**
 * Works around a Chromium canvas bug where a `font` string with leading whitespace is rejected
 * (falls back to `10px sans-serif`), which makes the WebGL renderer measure/draw glyphs with the
 * wrong font.
 */
export function ensureCanvasFontLeadingWhitespaceFix(targetWindow: Window): void {
  if (needsCanvasFontTrim === undefined) {
    const ctx = targetWindow.document.createElement('canvas').getContext('2d');
    if (ctx) {
      ctx.font = ' 24px monospace';
      needsCanvasFontTrim = ctx.font === '10px sans-serif';
    } else {
      needsCanvasFontTrim = false;
    }
  }
  if (!needsCanvasFontTrim || patchedCanvasRealms.has(targetWindow)) {
    return;
  }
  patchedCanvasRealms.add(targetWindow);

  const windowWithCtors = targetWindow as Window & typeof globalThis;
  for (const ctor of [windowWithCtors.CanvasRenderingContext2D, windowWithCtors.OffscreenCanvasRenderingContext2D]) {
    const proto: object | undefined = ctor?.prototype;
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'font');
    if (!proto || !descriptor?.set) {
      continue;
    }
    const originalSet = descriptor.set;
    Object.defineProperty(proto, 'font', {
      ...descriptor,
      set(this: unknown, value: string) {
        if (typeof value === 'string' && value.length > 0) {
          const firstChar = value.charCodeAt(0);
          if (firstChar === 32 || firstChar === 9 || firstChar === 10 || firstChar === 12 || firstChar === 13) {
            value = value.replace(leadingCssWhitespace, '');
          }
        }
        originalSet.call(this, value);
      },
    });
  }
}
