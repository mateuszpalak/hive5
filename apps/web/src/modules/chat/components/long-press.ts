import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

/** how long a finger rests on a message before its actions open */
export const LONG_PRESS_MS = 450;
/** a finger that moves further than this is scrolling, not pressing */
const MOVE_TOLERANCE_PX = 10;
/** a press that starts on a control (a link, a reaction chip, a profile) keeps its own behaviour */
const INTERACTIVE = 'a[href],button,input,textarea,select,label,[role="button"],[role="link"],[contenteditable="true"]';

export interface LongPressHandlers {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onPointerLeave: () => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
}

/**
 * The click a browser may send when the finger lifts lands on whatever opened under it (the
 * sheet's backdrop would close the sheet at once): swallow it, wherever it lands, shortly after the
 * finger lifts (a later click, e.g. from a keyboard or a screen reader, goes through).
 */
function swallowNextClick(): void {
  let timeout = setTimeout(() => done(), 5000);
  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    done();
  };
  const lifted = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => done(), 400);
  };
  const done = () => {
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('pointerup', lifted, true);
    document.removeEventListener('pointerdown', done, true);
    clearTimeout(timeout);
  };
  document.addEventListener('click', swallow, true);
  document.addEventListener('pointerup', lifted, true);
  document.addEventListener('pointerdown', done, true);
}

/**
 * Long press with a finger (touch pointers only: a mouse keeps hover and right click). Moving the
 * finger (scrolling) or lifting it early cancels; after a long press the click that follows is
 * swallowed, and so is the browser's own context menu for the press.
 */
export function useLongPress(onLongPress: () => void, enabled = true): LongPressHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const latest = useRef(onLongPress);
  useEffect(() => {
    latest.current = onLongPress;
  });
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  useEffect(() => cancel, []);

  return {
    onPointerDown: (e) => {
      fired.current = false;
      if (!enabled || e.pointerType !== 'touch' || !e.isPrimary) return;
      if ((e.target as Element | null)?.closest?.(INTERACTIVE)) return;
      cancel();
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        timer.current = null;
        start.current = null;
        fired.current = true;
        swallowNextClick();
        navigator.vibrate?.(10);
        latest.current();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_TOLERANCE_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu: (e) => {
      // Android opens its own menu (or text selection) on a long press
      if (timer.current || fired.current) e.preventDefault();
    },
  };
}
