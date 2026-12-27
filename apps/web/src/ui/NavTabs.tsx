import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CountBadge } from './Badge';
import { cn } from './cn';
import { SelectionMark } from './SelectionMark';
import { PAGE_WIDTH, type PageWidth } from './page-width';
import { ScrollEdges, useScrollEdges } from './ScrollEdges';

export function pillClass(selected: boolean, marked = false): string {
  return cn(
    'inline-flex h-control-md shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--motion-exit) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none [&>svg]:size-3.5',
    marked && 'relative isolate',
    selected ? (marked ? 'border-transparent text-fg' : 'border-border-strong bg-selected text-fg') : 'border-border text-muted hover:bg-hover hover:text-fg',
  );
}

export const PILL_MARK = 'border border-border-strong';

export interface NavTabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  to: string;
  search?: Record<string, unknown>;
  hash?: string;
  icon?: ReactNode;
  count?: number;
}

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
  width?: PageWidth;
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const markGroup = useId();
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  const { edges, measure, nudge } = useScrollEdges(listRef);
  const selectedIndex = items.findIndex((it) => it.id === value);
  const stop = selectedIndex >= 0 ? selectedIndex : 0;

  useEffect(() => {
    refs.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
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
  const bar = variant === 'bar';

  const row = (
    <div className="relative -mx-1">
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        className="relative -my-1 flex gap-1.5 overflow-x-auto p-1 [scrollbar-width:none] sm:flex-wrap sm:overflow-x-visible [&::-webkit-scrollbar]:hidden"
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
              className={pillClass(selected, true)}
            >
              {it.icon}
              {it.label}
              {it.count ? <CountBadge count={it.count} tone="quiet" /> : null}
              {selected && <SelectionMark group={markGroup} className={PILL_MARK} />}
            </Link>
          );
        })}
      </div>
      <ScrollEdges edges={edges} onNudge={nudge} />
    </div>
  );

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
