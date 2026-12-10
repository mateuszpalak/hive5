import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from './cn';

export function afterMotion(el: Element | null, done: () => void, subtree = true): () => void {
  let cancelled = false;
  const finish = () => {
    if (!cancelled) done();
  };
  const running = (el && typeof el.getAnimations === 'function' ? el.getAnimations({ subtree }) : []).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
  if (running.length === 0) {
    finish();
  } else {
    void Promise.allSettled(running.map((a) => a.finished)).then(finish);
  }
  return () => {
    cancelled = true;
  };
}

export type PresenceState = 'open' | 'closed';

export interface Presence<T extends HTMLElement> {
  mounted: boolean;
  state: PresenceState;
  ref: React.RefObject<T | null>;
}

export function usePresence<T extends HTMLElement = HTMLDivElement>(open: boolean): Presence<T> {
  const ref = useRef<T>(null);
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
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
  className?: string;
  outerClassName?: string;
}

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
