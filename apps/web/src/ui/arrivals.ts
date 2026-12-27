import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { sectionEnter } from './springs';

const ARRIVAL_RISE_PX = 8;
const NEWEST_CHECKED = 3;

export function useArrivals(container: RefObject<HTMLElement | null>, items: readonly { id: string }[], attribute: string): void {
  const ids = useMemo(() => items.map((item) => item.id), [items]);
  const seen = useRef<Set<string> | null>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const known = seen.current;
    seen.current = new Set(ids);
    const root = container.current;
    if (!known || reduced || !root) return;
    for (const id of ids.slice(-NEWEST_CHECKED)) {
      if (known.has(id)) continue;
      const el = root.querySelector(`[${attribute}="${CSS.escape(id)}"]`);
      if (el) void animate(el, { opacity: [0, 1], y: [ARRIVAL_RISE_PX, 0] }, sectionEnter);
    }
  }, [container, ids, attribute, reduced]);
}
