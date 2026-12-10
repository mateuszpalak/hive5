import { useRef, type KeyboardEvent } from 'react';
import { AtSign, Bot, Layers, MessageSquareDot, MessagesSquare, type LucideIcon } from 'lucide-react';
import type { SidebarFilter } from '@/module-api';
import { cn } from '@/ui';
import { SIDEBAR_FILTERS, useSidebarFilter } from './sidebar-filter';
import { useModulesOff } from '@/lib/org-modules';
import { moduleOf, sidebarCountHooks } from './modules';
import { lazyRecord } from '@/lib/i18n';
import { shellMessages } from './messages';

export const SIDEBAR_FILTER_LABEL: Readonly<Record<SidebarFilter, string>> = lazyRecord(SIDEBAR_FILTERS, (f) => shellMessages.t(`sidebar.filter.${f}`));

const ICON: Record<SidebarFilter, LucideIcon> = { all: Layers, unread: MessageSquareDot, mentions: AtSign, dm: MessagesSquare, agents: Bot };

export const SIDEBAR_PANEL_ID = 'sidebar-conversations';
export const sidebarTabId = (f: SidebarFilter) => `sidebar-filter-${f}`;

/** Sum of every module's per-filter counts. The hook list is fixed at build time, so the call order is stable. */
function useSidebarCounts(): Partial<Record<SidebarFilter, number>> {
  const total: Partial<Record<SidebarFilter, number>> = {};
  const off = useModulesOff();
  for (const useCounts of sidebarCountHooks) {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- sidebarCountHooks is a module-level constant, so the hooks run in the same order on every render
    const counts = useCounts();
    // PLQ-639 (D86): the hook still runs (stable order), but a module switched off in the org adds nothing
    if (off.has(moduleOf(useCounts) ?? '')) continue;
    for (const [f, n] of Object.entries(counts) as [SidebarFilter, number][]) total[f] = (total[f] ?? 0) + n;
  }
  return total;
}

/**
 * Compact segmented switch (a tablist: ←/→, Home/End) above the conversation lists. Inactive filters
 * show only their icon (+ a count badge), the selected one grows to show its name.
 */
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
    <div className="px-2 pt-2">
      <div role="tablist" aria-label={shellMessages.t('sidebar.filterLabel')} className="flex gap-px rounded-lg bg-sidebar-ink/5 p-0.5">
        {SIDEBAR_FILTERS.map((f, i) => {
          const Icon = ICON[f];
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
              title={SIDEBAR_FILTER_LABEL[f]}
              onClick={() => setFilter(f)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={cn(
                'relative flex h-7 min-w-7 basis-7 items-center justify-center gap-1 rounded-md px-1 text-xs font-medium',
                'transition-[flex-grow,background-color,color] duration-200 ease-out motion-reduce:transition-none',
                selected ? 'grow bg-sidebar-active text-sidebar-ink shadow-[0_1px_2px_rgb(0_0_0/0.35)]' : 'grow-0 text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-fg',
              )}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span className={cn(selected ? 'min-w-0 truncate' : 'sr-only')}>{SIDEBAR_FILTER_LABEL[f]}</span>
              {count > 0 && <span className="sr-only">, {count}</span>}
              {/* the selected filter's list shows its own counts; the pill keeps the room for its name */}
              {count > 0 && !selected && (
                <span
                  aria-hidden
                  className={cn(
                    'absolute -top-1 -right-0.5 min-w-3.5 rounded-full px-1 text-center text-2xs leading-3.5 font-semibold tabular-nums',
                    // D71: honey only where it is addressed to me (mentions); everything else is the quiet counter
                    f === 'mentions' ? 'bg-accent text-accent-fg' : 'bg-accent-soft text-accent-hover ring-1 ring-sidebar',
                  )}
                >
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
