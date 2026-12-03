import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from './cn';

/**
 * Motion for things that open and close (the tokens and `motion-*` utilities live in styles.css).
 *
 * - `usePresence(open)`: keeps an overlay mounted while its exit animation plays. Put
 *   `data-state={state}` and a `motion-*` utility (`motion-pop`, `motion-drop`, `motion-fade`,
 *   `motion-sheet`, `motion-drawer-left`, `motion-drawer-right`) on the animated element(s) and the
 *   `ref` on an element that contains them.
 * - `<Collapse open>`: a height fold (grid rows 0fr <-> 1fr) whose content stays mounted until it
 *   has folded away.
 *
 * Without running animations (jsdom, `animation: none`) everything happens synchronously, so a
 * closed overlay leaves the DOM in the same commit.
 */

/**
 * Calls `done` once the animations / transitions on `el` (and, with `subtree`, below it) have
 * finished. Endless ones (a spinner inside) are ignored.
 */
export function afterMotion(el: Element | null, done: () => void, subtree = true): () => void {
  let cancelled = false;
  const finish = () => {
    if (!cancelled) done();
  };
  const running = (el && typeof el.getAnimations === 'function' ? el.getAnimations({ subtree }) : []).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
  if (running.length === 0) {
    finish();
  } else {
    // a cancelled animation (the element re-opened, or was removed) rejects `finished`
    void Promise.allSettled(running.map((a) => a.finished)).then(finish);
  }
  return () => {
    cancelled = true;
  };
}

export type PresenceState = 'open' | 'closed';

export interface Presence<T extends HTMLElement> {
  /** render the element (open, or still leaving) */
  mounted: boolean;
  /** `data-state` for the animated element(s): 'closed' while leaving */
  state: PresenceState;
  ref: React.RefObject<T | null>;
}

/** Keeps a closing overlay mounted until its exit animation ends (see the file comment). */
export function usePresence<T extends HTMLElement = HTMLDivElement>(open: boolean): Presence<T> {
  const ref = useRef<T>(null);
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  // derived state: the render that closes it starts the exit (no extra frame where it is gone)
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open);
  }
  useLayoutEffect(() => {
    if (!leaving) return;
    return afterMotion(ref.current, () => setLeaving(false));
  }, [leaving]);
  return { mounted: open || leaving, state: open ? 'open' : 'closed', ref };
}

export interface CollapseProps {
  open: boolean;
  children: ReactNode;
  id?: string;
  /** classes on the inner (clipping) element: put padding here so it folds away too */
  className?: string;
  /** classes on the outer grid element */
  outerClassName?: string;
}

/**
 * A height fold for a section that opens in place (accordions, "details" panes, sidebar groups).
 * Folded, the content is unmounted; while it moves it is inert and clipped. The first render does
 * not animate.
 */
export function Collapse({ open, children, id, className, outerClassName }: CollapseProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setMoving(true);
  }
  useLayoutEffect(() => {
    if (!moving) return;
    return afterMotion(ref.current, () => setMoving(false), false);
  }, [moving, open]);
  const mounted = open || moving;
  return (
    <div ref={ref} id={id} data-state={open ? 'open' : 'closed'} inert={!open} className={cn('motion-collapse', outerClassName)}>
      <div className={cn((moving || !open) && 'overflow-hidden', className)}>{mounted && children}</div>
    </div>
  );
}
