import { useId } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { NavView } from '@/module-api';
import { cn, Collapse, SelectionMark } from '@/ui';
import { activeView } from './nav';
import { usePanelGroups } from './panel-groups';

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

export const SIDEBAR_ROW =
  'relative isolate flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch';

function ViewRow({ view, active, markGroup }: { view: NavView; active: boolean; markGroup: string }) {
  const Icon = view.icon;
  const body = (
    <>
      {Icon && <Icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{view.label}</span>
      {view.note && <span className="shrink-0 text-xs text-subtle">{view.note}</span>}
      <ViewCount view={view} />
    </>
  );
  if (view.onSelect) {
    return (
      <button type="button" onClick={view.onSelect} data-panel-view={view.id} className={cn(SIDEBAR_ROW, 'text-muted hover:bg-selected hover:text-ink')}>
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
      className={cn(SIDEBAR_ROW, active ? 'text-ink' : 'text-muted hover:bg-selected hover:text-ink')}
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

export function MenuViews({ views }: { views: readonly NavView[] }) {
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

export function FoldableViews({ views, openByDefault }: { views: readonly NavView[]; openByDefault: readonly string[] }) {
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
