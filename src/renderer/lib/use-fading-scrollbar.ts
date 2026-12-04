import { useCallback, useEffect, useRef } from 'react';
import type { UIEvent } from 'react';

const HIDE_AFTER_MS = 900;

/**
 * Show the scrollbar while the element is scrolling, then let it fade out (VS Code style).
 * Pair with the `.fading-scrollbar` CSS class; this only toggles `.scrolling`.
 */
export function useFadingScrollbar(): (e: UIEvent<HTMLElement>) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
    },
    [],
  );

  return useCallback((e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    el.classList.add('scrolling');
    if (timer.current) {
      clearTimeout(timer.current);
    }
    timer.current = setTimeout(() => el.classList.remove('scrolling'), HIDE_AFTER_MS);
  }, []);
}
