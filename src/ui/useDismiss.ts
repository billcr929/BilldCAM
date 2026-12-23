import { useEffect, useRef, type RefObject } from 'react';

/** Close a drop-down on Esc, or on a press outside `inside`. That Esc does nothing else. */
export function useDismiss(open: boolean, inside: RefObject<HTMLElement | null>, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const press = (e: MouseEvent) => {
      if (!inside.current?.contains(e.target as Node)) latest.current();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      latest.current();
    };
    window.addEventListener('mousedown', press);
    // Before the app's own keys see it.
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('mousedown', press);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open, inside]);
}
