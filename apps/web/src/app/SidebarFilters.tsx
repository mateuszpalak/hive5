import { Check, ChevronDown } from 'lucide-react';
import type { SidebarFilter } from '@/module-api';
import { cn, Menu } from '@/ui';
import { SIDEBAR_FILTERS, useSidebarFilter } from './sidebar-filter';
import { useModulesOff } from '@/lib/org-modules';
import { moduleOf, sidebarCountHooks } from './modules';
import { lazyRecord } from '@/lib/i18n';
import { shellMessages } from './messages';

export const SIDEBAR_FILTER_LABEL: Readonly<Record<SidebarFilter, string>> = lazyRecord(SIDEBAR_FILTERS, (f) => shellMessages.t(`sidebar.filter.${f}`));

export const SIDEBAR_PANEL_ID = 'sidebar-conversations';
export const SIDEBAR_FILTER_TRIGGER_ID = 'sidebar-filter';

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
  return (
    <Menu
      items={SIDEBAR_FILTERS.map((f) => ({
        label: SIDEBAR_FILTER_LABEL[f],
        icon: f === filter ? <Check /> : <span className="size-3.5" />,
        hint: f !== 'all' && counts[f] ? counts[f] : undefined,
        onSelect: () => setFilter(f),
      }))}
      trigger={(p) => (
        <button
          {...p}
          id={SIDEBAR_FILTER_TRIGGER_ID}
          type="button"
          aria-label={`${shellMessages.t('sidebar.filterLabel')}: ${SIDEBAR_FILTER_LABEL[filter]}`}
          className={cn(
            'flex h-control-sm items-center gap-1 rounded-sm px-2 text-xs font-medium transition-colors hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
            filter === 'all' ? 'text-muted' : 'bg-selected text-ink',
          )}
        >
          {SIDEBAR_FILTER_LABEL[filter]}
          <ChevronDown aria-hidden className="size-3 text-subtle" />
        </button>
      )}
    />
  );
}
