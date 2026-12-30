import { useId } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import type { NavItem, NavView, SidebarSection } from '@/module-api';
import { ChevronRight } from 'lucide-react';
import { cn, Collapse, SelectionMark } from '@/ui';
import { useSidebarFilter } from '../sidebar-filter';
import { SIDEBAR_PANEL_ID, SIDEBAR_FILTER_TRIGGER_ID, SidebarFilters } from '../SidebarFilters';
import { shellMessages } from '../messages';
import { activeView, HOME_PATH, sectionBlocks, useNoViews } from './nav';
import { OrgProjectSwitcher } from './OrgSwitcher';
import { useLimitsOnBar } from '../status-bar/limits-on-bar';
import { usePanelGroups } from './panel-groups';
import { HomeApps } from './HomeApps';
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
      <div id={SIDEBAR_PANEL_ID} role="group" aria-labelledby={SIDEBAR_FILTER_TRIGGER_ID} className="mt-2 space-y-4">
        {list}
      </div>
    </div>
  );
}

function ViewCount({ view }: { view: NavView }) {
  if (!view.count) return null;
  return (
    <span title={view.countLabel} className={cn('text-xs tabular-nums', view.waiting ? 'rounded-xs bg-waiting px-1.5 py-px font-medium text-on-waiting' : 'text-subtle')}>
      {view.countLabel ? (
        <>
          <span aria-hidden>{view.count}</span>
          <span className="sr-only">{view.countLabel}</span>
        </>
      ) : (
        view.count
      )}
    </span>
  );
}

export function useActiveView(views: readonly NavView[]): NavView | null {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search: Readonly<Record<string, unknown>> = useRouterState({ select: (s) => s.location.search as Readonly<Record<string, unknown>> });
  return activeView(views, pathname, search);
}

interface ViewGroup {
  id: string;
  group: string | undefined;
  views: NavView[];
}

function viewGroups(views: readonly NavView[]): ViewGroup[] {
  const groups: ViewGroup[] = [];
  for (const view of views) {
    const last = groups.at(-1);
    if (last && last.group === view.group) last.views.push(view);
    else groups.push({ id: view.groupId ?? view.group ?? '', group: view.group, views: [view] });
  }
  return groups;
}

const VIEW_ROW =
  'relative isolate flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch';

function ViewRow({ view, active, markGroup }: { view: NavView; active: boolean; markGroup: string }) {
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
      <button type="button" onClick={view.onSelect} data-panel-view={view.id} className={cn(VIEW_ROW, 'text-muted hover:bg-selected hover:text-ink')}>
        {body}
      </button>
    );
  }
  return (
    <Link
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
}

function ViewRows({ views, current, markGroup }: { views: readonly NavView[]; current: NavView | null; markGroup: string }) {
  return views.map((view) => <ViewRow key={view.id} view={view} active={view === current} markGroup={markGroup} />);
}

function GroupLabel({ children }: { children: string }) {
  return <div className="px-2 pt-3 pb-1 text-xs font-medium text-subtle">{children}</div>;
}

function PanelViews({ views }: { views: readonly NavView[] }) {
  const current = useActiveView(views);
  const markGroup = useId();
  return (
    <div className="space-y-px">
      {viewGroups(views).map(({ id, group, views: list }) => (
        <div key={id} className="space-y-px">
          {group && <GroupLabel>{group}</GroupLabel>}
          <ViewRows views={list} current={current} markGroup={markGroup} />
        </div>
      ))}
    </div>
  );
}

function FoldableViews({ views, openByDefault }: { views: readonly NavView[]; openByDefault: readonly string[] }) {
  const current = useActiveView(views);
  const { isOpen, toggle } = usePanelGroups(openByDefault);
  const baseId = useId();
  const markGroup = useId();
  return (
    <div>
      {viewGroups(views).map(({ id, group, views: list }) => {
        const holdsCurrent = current !== null && list.includes(current);
        const open = holdsCurrent || isOpen(id);
        const listId = `${baseId}-${id}`;
        if (!group) return <ViewRows key={id} views={list} current={current} markGroup={markGroup} />;
        return (
          <div key={id} data-panel-group={id}>
            {holdsCurrent ? (
              <GroupLabel>{group}</GroupLabel>
            ) : (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => toggle(id)}
                className="mt-2 flex min-h-6 w-full items-center gap-1 rounded-sm px-2 text-left text-xs font-medium text-subtle transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch"
              >
                <span className="min-w-0 truncate">{group}</span>
                <ChevronRight aria-hidden className={cn('size-3 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
              </button>
            )}
            <Collapse id={listId} open={open} className="space-y-px">
              <ViewRows views={list} current={current} markGroup={markGroup} />
            </Collapse>
          </div>
        );
      })}
    </div>
  );
}

function PanelHeading({ item }: { item: NavItem }) {
  const onSectionPage = useRouterState({ select: (s) => s.location.pathname === item.to });
  const Action = item.pageHasPanelAction && onSectionPage ? undefined : item.panelAction;
  return (
    <div className="flex h-8 items-center gap-1.5 pr-1 pl-2">
      <h2 className="min-w-0 flex-1 truncate font-semibold text-ink">{item.label}</h2>
      {Action && <Action />}
    </div>
  );
}

function PanelBody({ item, drawer }: { item: NavItem; drawer: boolean }) {
  const limitsOnBar = useLimitsOnBar();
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
        {views.length > 0 && (item.foldableGroups ? <FoldableViews views={views} openByDefault={item.foldableGroups.openByDefault} /> : <PanelViews views={views} />)}
        {after.length > 0 && <SectionBlocks blocks={after} />}
      </nav>
      {home && <HomeApps className="shrink-0 border-t border-line px-4 py-2" />}
      {home && (drawer || !limitsOnBar) && <LimitMeters className="shrink-0 border-t border-line px-4 py-2.5" />}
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
      <PanelBody key={item.to} item={item} drawer={drawer} />
    </aside>
  );
}
