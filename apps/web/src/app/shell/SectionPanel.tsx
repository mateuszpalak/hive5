import { Link, useRouterState } from '@tanstack/react-router';
import type { NavItem, NavView, SidebarSection } from '@/module-api';
import { cn } from '@/ui';
import { useSidebarFilter } from '../sidebar-filter';
import { SIDEBAR_PANEL_ID, SidebarFilters, sidebarTabId } from '../SidebarFilters';
import { shellMessages } from '../messages';
import { activeView, HOME_PATH, sectionBlocks, useNoViews } from './nav';
import { OrgProjectSwitcher } from './OrgSwitcher';
import { LimitMeters } from './LimitMeters';
import { SECTION_PANEL_ID } from './layout';

function SectionBlocks({ blocks }: { blocks: SidebarSection[] }) {
  const [filter] = useSidebarFilter();
  const filtered = blocks.some((b) => b.filters);
  const shown = filtered ? blocks.filter((b) => filter === 'all' || b.filters?.includes(filter)) : blocks;
  const list = shown.map(({ id, component: Block }) => <Block key={id} />);
  if (!filtered) return <div className="space-y-4">{list}</div>;
  return (
    <>
      <SidebarFilters />
      <div id={SIDEBAR_PANEL_ID} role="tabpanel" aria-labelledby={sidebarTabId(filter)} className="mt-2 space-y-4">
        {list}
      </div>
    </>
  );
}

function ViewCount({ view }: { view: NavView }) {
  if (!view.count) return null;
  return view.waiting ? (
    <span className="rounded-xs bg-waiting px-1.5 py-px text-xs font-medium text-on-waiting tabular-nums">{view.count}</span>
  ) : (
    <span className="text-xs text-subtle tabular-nums">{view.count}</span>
  );
}

export function useActiveView(views: readonly NavView[]): NavView | null {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search: Readonly<Record<string, unknown>> = useRouterState({ select: (s) => s.location.search as Readonly<Record<string, unknown>> });
  return activeView(views, pathname, search);
}

function viewGroups(views: readonly NavView[]): { group: string | undefined; views: NavView[] }[] {
  const groups: { group: string | undefined; views: NavView[] }[] = [];
  for (const view of views) {
    const last = groups.at(-1);
    if (last && last.group === view.group) last.views.push(view);
    else groups.push({ group: view.group, views: [view] });
  }
  return groups;
}

function PanelViews({ views }: { views: readonly NavView[] }) {
  const current = useActiveView(views);
  return (
    <div className="space-y-px">
      {viewGroups(views).map(({ group, views: list }) => (
        <div key={group ?? ''} className="space-y-px">
          {group && <div className="px-2 pt-3 pb-1 text-xs font-medium text-subtle">{group}</div>}
          {list.map((view) => {
            const active = view === current;
            const Icon = view.icon;
            return (
              <Link
                key={view.id}
                to={view.to as never}
                search={(view.search ?? {}) as never}
                activeOptions={{ exact: true }}
                aria-current={active ? 'page' : undefined}
                data-panel-view={view.id}
                className={cn(
                  'flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch',
                  active ? 'bg-selected text-ink' : 'text-muted hover:bg-selected hover:text-ink',
                )}
              >
                {Icon && <Icon className="size-3.5 shrink-0 text-subtle" aria-hidden />}
                <span className="min-w-0 flex-1 truncate">{view.label}</span>
                {view.note && <span className="shrink-0 text-xs text-subtle">{view.note}</span>}
                <ViewCount view={view} />
              </Link>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PanelBody({ item }: { item: NavItem }) {
  const useViews = item.useViews ?? useNoViews;
  const views = useViews();
  const home = item.to === HOME_PATH;
  const blocks = sectionBlocks(item.to);
  return (
    <>
      <div className="shrink-0 px-2 pt-2.5 pb-1">{home ? <OrgProjectSwitcher /> : <h2 className="flex h-8 items-center truncate px-2 font-semibold text-ink">{item.label}</h2>}</div>
      <nav aria-label={item.label} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3 scrollbar-thin">
        {views.length > 0 && <PanelViews views={views} />}
        {blocks.length > 0 && (
          <div className={cn(views.length > 0 && 'mt-4')}>
            <SectionBlocks blocks={blocks} />
          </div>
        )}
      </nav>
      {home && <LimitMeters className="shrink-0 border-t border-line px-4 py-2.5" />}
    </>
  );
}

export function SectionPanel({ item, className }: { item: NavItem; className?: string }) {
  return (
    <aside id={SECTION_PANEL_ID} aria-label={shellMessages.t('sidebar.panel')} data-section={item.to} className={cn('flex h-full w-section-panel shrink-0 flex-col bg-panel text-ink', className)}>
      <div className="titlebar-inset" data-tauri-drag-region />
      <PanelBody key={item.to} item={item} />
    </aside>
  );
}
