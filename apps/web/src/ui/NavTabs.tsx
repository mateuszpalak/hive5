import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { CountBadge } from './Badge';
import { cn } from './cn';
import { PAGE_WIDTH, type PageWidth } from './page-width';

/** the scroll-edge fade with its chevron: fades in / out (visibility follows, so a hidden one takes no clicks) */
const EDGE = 'pointer-events-none absolute inset-y-0 flex items-center from-50% to-transparent transition-[opacity,visibility] duration-(--motion-exit) ease-enter';

/**
 * The one pill of every tab and filter row (`NavTabs`, the pill `Tabs`): 28 px (40 on touch), fully
 * rounded, a 13 px label, 10 px side padding and a hairline stroke. The selected pill has the
 * `selected` fill, the primary text and the stronger stroke; the others are secondary text on no fill.
 * docs/DESIGN.md "Tabs and filters are pills" (D69).
 */
export function pillClass(selected: boolean): string {
  return cn(
    'inline-flex h-control-md shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--motion-exit) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none [&>svg]:size-3.5',
    selected ? 'border-border-strong bg-selected text-fg' : 'border-border text-muted hover:bg-hover hover:text-fg',
  );
}

/** One tab of a section's tab row: a real link to the tab's own route (path, `?search`, `#hash`). */
export interface NavTabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  to: string;
  search?: Record<string, unknown>;
  hash?: string;
  icon?: ReactNode;
  /** quiet honey counter after the label (unread, waiting, updates); hidden at 0 */
  count?: number;
}

/**
 * The tab row at the top of a section screen (D59; pills since D69): every sub-page, view or category
 * of a section is a pill here, not a row in the left sidebar. Each tab is a link to its own route, so
 * deep links, back / forward, middle-click and ⌘K commands keep working; the page reads the active tab
 * from the URL and passes it as `value`.
 *
 * a11y: `role="tablist"` with `aria-selected` tabs and a roving tab stop. ←/→ (Home/End) move the
 * focus, Enter or Space opens the focused tab (manual activation: arrowing through never navigates).
 * On a phone a row wider than the screen scrolls sideways, with a fade and a chevron at the clipped
 * edge and the selected pill kept in view; from `sm` up the pills wrap, nothing scrolls sideways.
 *
 * `bar` (default): the section's row flush under the `PageHeader`, inside the section's max width
 * (`width`: the same as the header's and the same on every tab of the section);
 * `pill`: the same pills inline in a page (a second level, e.g. a settings group's panels).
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
  /** `bar`: the section's max width, the same as the `PageHeader`'s (default `wide`) */
  width?: PageWidth;
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  const [edges, setEdges] = useState({ start: false, end: false });
  const selectedIndex = items.findIndex((it) => it.id === value);
  // the tab stop: the selected tab, or the first one when none is (a page below the tabs' routes)
  const stop = selectedIndex >= 0 ? selectedIndex : 0;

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

  const row = (
    <div className="relative">
      {/* -m-1 p-1: room for the focus ring inside the scroll box, the first pill still on the edge */}
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        className="relative -m-1 flex gap-1.5 overflow-x-auto p-1 [scrollbar-width:none] sm:flex-wrap sm:overflow-x-visible [&::-webkit-scrollbar]:hidden"
      >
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
              className={pillClass(selected)}
            >
              {it.icon}
              {it.label}
              {it.count ? <CountBadge count={it.count} tone="quiet" /> : null}
            </Link>
          );
        })}
      </div>
      {/* pointer-only helpers: keyboard users move through the tabs with ←/→ */}
      <div aria-hidden={!edges.start || undefined} className={cn(EDGE, 'left-0 bg-linear-to-r from-bg pr-8', edges.start ? 'opacity-100' : 'invisible opacity-0')}>
        <button type="button" tabIndex={-1} aria-hidden onClick={() => nudge(-1)} className="pointer-events-auto grid size-7 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg">
          <ChevronLeft className="size-4" />
        </button>
      </div>
      <div aria-hidden={!edges.end || undefined} className={cn(EDGE, 'right-0 bg-linear-to-l from-bg pl-8', edges.end ? 'opacity-100' : 'invisible opacity-0')}>
        <button type="button" tabIndex={-1} aria-hidden onClick={() => nudge(1)} className="pointer-events-auto grid size-7 place-items-center rounded-full text-muted hover:bg-hover hover:text-fg">
          <ChevronRight className="size-4" />
        </button>
      </div>
    </div>
  );

  // `bar` sits flat on the content plane inside the section's max width, so the first pill starts at
  // the page title's left edge
  return bar ? (
    <div data-nav-tabs className={cn('mx-auto w-full shrink-0 px-4 sm:px-6', PAGE_WIDTH[width], className)}>
      {row}
    </div>
  ) : (
    <div data-nav-tabs className={className}>
      {row}
    </div>
  );
}
