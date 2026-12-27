import { Link, useRouterState } from '@tanstack/react-router';
import type { NavItem, NavView, SidebarSection } from '@/module-api';
import { useId } from 'react';
import { cn, SelectionMark } from '@/ui';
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
    <div>
      <SidebarFilters />
      <div id={SIDEBAR_PANEL_ID} role="tabpanel" aria-labelledby={sidebarTabId(filter)} className="mt-2 space-y-4">
        {list}
      </div>
    </div>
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

const VIEW_ROW =
  'relative isolate flex min-h-7 w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch';

function PanelViews({ views }: { views: readonly NavView[] }) {
  const current = useActiveView(views);
  const markGroup = useId();
  return (
    <div className="space-y-px">
      {viewGroups(views).map(({ group, views: list }) => (
        <div key={group ?? ''} className="space-y-px">
          {group && <div className="px-2 pt-3 pb-1 text-xs font-medium text-subtle">{group}</div>}
          {list.map((view) => {
            const active = view === current;
            const Icon = view.icon;
            const body = (
              <>
                {Icon && <Icon className="size-3.5 shrink-0 text-subtle" aria-hidden />}
                <span className="min-w-0 flex-1 truncate">{view.label}</span>
                {view.note && <span className="shrink-0 text-xs text-subtle">{view.note}</span>}
                <ViewCount view={view} />
              </>
            );
            if (view.onSelect) {
              return (
                <button key={view.id} type="button" onClick={view.onSelect} data-panel-view={view.id} className={cn(VIEW_ROW, 'text-muted hover:bg-selected hover:text-ink')}>
                  {body}
                </button>
              );
            }
            return (
              <Link
                key={view.id}
                to={view.to as never}
                search={(view.search ?? {}) as never}
                activeOptions={{ exact: true }}
                aria-current={active ? 'page' : undefined}
                data-panel-view={view.id}
                className={cn(VIEW_ROW, active ? 'text-ink' : 'text-muted hover:bg-selected hover:text-ink')}
              >
                {active && <SelectionMark group={markGroup} />}
                {body}
              </Link>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PanelHeading({ item }: { item: NavItem }) {
  const Action = item.panelAction;
  return (
    <div className="flex h-8 items-center gap-1.5 pr-1 pl-2">
      <h2 className="min-w-0 flex-1 truncate font-semibold text-ink">{item.label}</h2>
      {Action && <Action />}
    </div>
  );
}

function PanelBody({ item }: { item: NavItem }) {
  const useViews = item.useViews ?? useNoViews;
  const views = useViews();
  const home = item.to === HOME_PATH;
  const blocks = sectionBlocks(item.to);
  const before = blocks.filter((b) => b.placement === 'before-views');
  const after = blocks.filter((b) => b.placement !== 'before-views');
  return (
    <>
      <div className="shrink-0 px-2 pt-2.5 pb-1">
        <PanelHeading item={item} />
      </div>
      <nav aria-label={item.label} className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-2 pb-3 scrollbar-thin">
        {before.length > 0 && <SectionBlocks blocks={before} />}
        {views.length > 0 && <PanelViews views={views} />}
        {after.length > 0 && <SectionBlocks blocks={after} />}
      </nav>
      {home && <LimitMeters className="shrink-0 border-t border-line px-4 py-2.5" />}
    </>
  );
}

export function SectionPanel({ item, className, drawer = false }: { item: NavItem; className?: string; drawer?: boolean }) {
  return (
    <aside id={SECTION_PANEL_ID} aria-label={shellMessages.t('sidebar.panel')} data-section={item.to} className={cn('flex h-full w-section-panel shrink-0 flex-col bg-panel text-ink', className)}>
      <div data-tauri-drag-region data-panel-top className={cn('flex h-topbar shrink-0 items-center border-b border-line px-2', drawer ? 'titlebar-pad' : 'titlebar-pad-rail')}>
        <div className="min-w-0 flex-1">
          <OrgProjectSwitcher />
        </div>
      </div>
      <PanelBody key={item.to} item={item} />
    </aside>
  );
}
