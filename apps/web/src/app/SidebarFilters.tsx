import { useRef, type KeyboardEvent } from 'react';
import type { SidebarFilter } from '@/module-api';
import { cn } from '@/ui';
import { SIDEBAR_FILTERS, useSidebarFilter } from './sidebar-filter';
import { useModulesOff } from '@/lib/org-modules';
import { moduleOf, sidebarCountHooks } from './modules';
import { lazyRecord } from '@/lib/i18n';
import { shellMessages } from './messages';

export const SIDEBAR_FILTER_LABEL: Readonly<Record<SidebarFilter, string>> = lazyRecord(SIDEBAR_FILTERS, (f) => shellMessages.t(`sidebar.filter.${f}`));

export const SIDEBAR_PANEL_ID = 'sidebar-conversations';
export const sidebarTabId = (f: SidebarFilter) => `sidebar-filter-${f}`;

function useSidebarCounts(): Partial<Record<SidebarFilter, number>> {
  const total: Partial<Record<SidebarFilter, number>> = {};
  const off = useModulesOff();
  for (const useCounts of sidebarCountHooks) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- sidebarCountHooks is a module-level constant, so the hooks run in the same order on every render
    const counts = useCounts();
    if (off.has(moduleOf(useCounts) ?? '')) continue;
    for (const [f, n] of Object.entries(counts) as [SidebarFilter, number][]) total[f] = (total[f] ?? 0) + n;
  }
  return total;
}

export function SidebarFilters() {
  const [filter, setFilter] = useSidebarFilter();
  const counts = useSidebarCounts();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const last = SIDEBAR_FILTERS.length - 1;
    const next = e.key === 'ArrowRight' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    setFilter(SIDEBAR_FILTERS[next]!);
  };

  return (
    <div role="tablist" aria-label={shellMessages.t('sidebar.filterLabel')} className="flex gap-px overflow-x-auto px-0.5 pt-1 pb-0.5 [scrollbar-width:none]">
      {SIDEBAR_FILTERS.map((f, i) => {
        const selected = f === filter;
        const count = counts[f] ?? 0;
        return (
          <button
            key={f}
            ref={(el) => {
              refs.current[i] = el;
            }}
            id={sidebarTabId(f)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={SIDEBAR_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            onClick={() => setFilter(f)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              'inline-flex h-control-sm shrink-0 items-center gap-1 rounded-sm px-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
              selected ? 'bg-selected text-ink' : 'text-muted hover:bg-selected hover:text-ink',
            )}
          >
            {SIDEBAR_FILTER_LABEL[f]}
            {count > 0 && f !== 'all' && <span className="text-subtle tabular-nums">{count > 99 ? '99+' : count}</span>}
          </button>
        );
      })}
    </div>
  );
}
