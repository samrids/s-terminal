import type { CSSProperties } from 'react';

/** Inline style carrying a tab/project color as the --item-color CSS variable. */
export function colorStyle(color: string | undefined): CSSProperties | undefined {
  return color ? ({ '--item-color': color } as CSSProperties) : undefined;
}
