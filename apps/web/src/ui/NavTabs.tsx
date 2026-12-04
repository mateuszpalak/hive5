import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { CountBadge } from './Badge';
import { cn } from './cn';
import { PAGE_WIDTH, type PageWidth } from './page-width';

/** the scroll-edge fade with its chevron: fades in / out (visibility follows, so a hidden one takes no clicks) */
const EDGE = 'pointer-events-none absolute inset-y-0 flex items-center from-50% to-transparent transition-[opacity,visibility] duration-(--motion-exit) ease-enter';

/** One tab of a section's tab bar: a real link to the tab's own route (path, `?search`, `#hash`). */
export interface NavTabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  to: string;
  search?: Record<string, unknown>;
  hash?: string;
  icon?: ReactNode;
  /** honey counter after the label (unread, waiting, updates); hidden at 0 */
  count?: number;
}

/**
 * The tab bar at the top of a section screen (D59): every sub-page, view or category of a section is
 * a tab here, not a row in the left sidebar. Each tab is a link to its own route, so deep links,
 * back / forward, middle-click and ⌘K commands keep working; the page reads the active tab from the
 * URL and passes it as `value`.
 *
 * a11y: `role="tablist"` with `aria-selected` tabs and a roving tab stop. ←/→ (Home/End) move the
 * focus, Enter or Space opens the focused tab (manual activation: arrowing through never navigates).
 * Too many tabs for the width scroll sideways, with a fade and a chevron at the clipped edge and the
 * selected tab kept in view (narrow windows and phones).
 *
 * Motion (`bar`): the honey underline slides from the old tab to the new one (layout token; placed
 * without animation on first render); the edge fades come and go with an opacity change.
 *
 * `bar` (default): underline tabs flush under the `PageHeader`, flat on the content plane, with a
 * hairline at the content's max width (`width`, the same as the header's);
 * `pill`: a compact segmented row inside a page (second level, e.g. a settings group's panels).
 */
export function NavTabs<T extends string>({
  items,
  value,
  label,
  variant = 'bar',
  width = 'wide',
  className,
}: {
  items: NavTabItem<T>[];
  value: T | null;
  label: string;
  variant?: 'bar' | 'pill';
  /** `bar`: the max width of the content below, the same as the `PageHeader`'s (default `wide`) */
  width?: PageWidth;
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  const [edges, setEdges] = useState({ start: false, end: false });
  const selectedIndex = items.findIndex((it) => it.id === value);
  // the tab stop: the selected tab, or the first one when none is (a page below the tabs' routes)
  const stop = selectedIndex >= 0 ? selectedIndex : 0;
  // the sliding underline (`bar`): measured from the selected tab; `animate` only once it was placed
  const [line, setLine] = useState<{ left: number; width: number; animate: boolean } | null>(null);
  const placeLine = useCallback(() => {
    const tab = refs.current[selectedIndex];
    const width = tab?.offsetWidth ?? 0;
    setLine((prev) => {
      if (!tab || width === 0) return null;
      const left = tab.offsetLeft;
      if (prev && prev.left === left && prev.width === width) return prev;
      return { left, width, animate: prev !== null };
    });
  }, [selectedIndex]);
  useLayoutEffect(() => {
    if (variant !== 'bar') return;
    placeLine();
    const tab = refs.current[selectedIndex];
    if (!tab || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(placeLine);
    ro.observe(tab);
    return () => ro.disconnect();
  }, [variant, selectedIndex, items.length, placeLine]);

  const measure = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const start = el.scrollLeft > 2;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [measure]);
  useEffect(() => {
    refs.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    measure();
  }, [selectedIndex, items.length, measure]);

  const onKeyDown = (e: KeyboardEvent<HTMLAnchorElement>, i: number) => {
    if (e.key === ' ') {
      e.preventDefault();
      e.currentTarget.click();
      return;
    }
    const last = items.length - 1;
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
  };
  const nudge = (dir: 1 | -1) => listRef.current?.scrollBy({ left: dir * 240, behavior: 'smooth' });
  const bar = variant === 'bar';
  const fade = bar ? 'from-bg' : 'from-surface-2';
  // `bar` sits flat on the content plane, inside the content's max width (its hairline too), so the
  // first tab's label starts at the page title's left edge
  const frame = (children: ReactNode) =>
    bar ? (
      <div className={cn('mx-auto w-full shrink-0 px-4 sm:px-6', PAGE_WIDTH[width], className)}>
        <div className="relative border-b border-border">{children}</div>
      </div>
    ) : (
      <div className={cn('relative', className)}>{children}</div>
    );

  return frame(
    <>
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        className={cn('relative flex overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', bar ? 'gap-5' : 'gap-1 rounded-lg bg-surface-2 p-1')}
      >
        {bar && line && (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute bottom-0 left-0 h-0.5 bg-accent',
              line.animate && 'transition-[translate,width] duration-(--motion-layout) ease-layout motion-reduce:transition-none',
            )}
            style={{ translate: `${line.left}px 0`, width: line.width }}
          />
        )}
        {items.map((it, i) => {
          const selected = i === selectedIndex;
          return (
            <Link
              key={it.id}
              ref={(el: HTMLAnchorElement | null) => {
                refs.current[i] = el;
              }}
              to={it.to as never}
              {...(it.search ? { search: it.search as never } : {})}
              {...(it.hash ? { hash: it.hash } : {})}
              role="tab"
              aria-selected={selected}
              tabIndex={i === stop ? 0 : -1}
              onKeyDown={(e: KeyboardEvent<HTMLAnchorElement>) => onKeyDown(e, i)}
              className={cn(
                'flex shrink-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--motion-exit) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none [&>svg]:size-4',
                bar
                  ? cn(
                      'h-control-lg border-b-2 focus-visible:rounded-md pointer-coarse:h-control-md',
                      selected ? cn(line ? 'border-transparent' : 'border-accent', 'text-fg') : 'border-transparent text-muted hover:text-fg',
                    )
                  : cn('h-control-md rounded-md px-2.5', selected ? 'bg-surface text-fg ring-1 ring-border' : 'text-muted hover:bg-hover hover:text-fg'),
              )}
            >
              {it.icon}
              {it.label}
              {it.count ? <CountBadge count={it.count} tone="quiet" /> : null}
            </Link>
          );
        })}
      </div>
      {/* pointer-only helpers: keyboard users move through the tabs with ←/→ */}
      <div aria-hidden={!edges.start || undefined} className={cn(EDGE, 'left-0 bg-linear-to-r pr-8', fade, bar && 'pl-1', edges.start ? 'opacity-100' : 'invisible opacity-0')}>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => nudge(-1)}
          className="pointer-events-auto grid size-7 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
        >
          <ChevronLeft className="size-4" />
        </button>
      </div>
      <div aria-hidden={!edges.end || undefined} className={cn(EDGE, 'right-0 bg-linear-to-l pl-8', fade, bar && 'pr-1', edges.end ? 'opacity-100' : 'invisible opacity-0')}>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => nudge(1)}
          className="pointer-events-auto grid size-7 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"
        >
          <ChevronRight className="size-4" />
        </button>
      </div>
    </>,
  );
}
