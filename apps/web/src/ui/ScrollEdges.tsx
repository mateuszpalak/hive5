import { useCallback, useEffect, useState, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from './cn';

/** the scroll-edge fade with its chevron: fades in / out (visibility follows, so a hidden one takes no clicks) */
const EDGE = 'pointer-events-none absolute inset-y-0 flex items-center from-50% to-transparent transition-[opacity,visibility] duration-(--motion-exit) ease-enter';

export interface ScrollEdgeState {
  /** content is clipped at the start (the row was scrolled) */
  start: boolean;
  /** content is clipped at the end */
  end: boolean;
}

/**
 * Which edges of a sideways-scrolling row clip its content, kept up to date on scroll and resize.
 * `measure` re-reads it (after the content changed); `nudge` scrolls the row by about a screenful.
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>) {
  const [edges, setEdges] = useState<ScrollEdgeState>({ start: false, end: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [ref, measure]);
  const nudge = useCallback((dir: 1 | -1) => ref.current?.scrollBy?.({ left: dir * 240, behavior: 'smooth' }), [ref]);
  return { edges, measure, nudge };
}

/**
 * The fades with a chevron at the clipped edges of a sideways-scrolling row (`NavTabs` and the
 * `SectionToolbar` filters on a phone). Place it in a `relative` box next to the scrolling element.
 * The chevrons are pointer-only helpers: keyboard users reach every item with Tab / ←/→, and the
 * focused item scrolls into view by itself.
 */
export function ScrollEdges({ edges, onNudge, className }: { edges: ScrollEdgeState; onNudge: (dir: 1 | -1) => void; className?: string }) {
  return (
    <>
      <div aria-hidden={!edges.start || undefined} className={cn(EDGE, 'left-0 bg-linear-to-r from-bg pr-8', edges.start ? 'opacity-100' : 'invisible opacity-0', className)}>
        <button type="button" tabIndex={-1} aria-hidden onClick={() => onNudge(-1)} className="pointer-events-auto grid size-7 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg">
          <ChevronLeft className="size-4" />
        </button>
      </div>
      <div aria-hidden={!edges.end || undefined} className={cn(EDGE, 'right-0 bg-linear-to-l from-bg pl-8', edges.end ? 'opacity-100' : 'invisible opacity-0', className)}>
        <button type="button" tabIndex={-1} aria-hidden onClick={() => onNudge(1)} className="pointer-events-auto grid size-7 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg">
          <ChevronRight className="size-4" />
        </button>
      </div>
    </>
  );
}
