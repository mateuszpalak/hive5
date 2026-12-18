import { Columns3, Layers, MoreHorizontal, Plus, RefreshCw, X } from 'lucide-react';
import type { TaskSourceKind } from '@hive/contracts';
import { TopBarActions, useSession } from '@/shell';
import { Button, Menu, SectionToolbar, Select, cn, type MenuItem } from '@/ui';
import { useLinearStatus, useLinearSync } from './api';
import { relativeTime, SOURCE_LABEL } from './format';
import { EMPTY_FILTERS, hasActiveFilters, type TaskFilters } from './logic';
import { LinearGlyph, useActorLookup } from './parts';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export interface BoardHeaderProps {
  title: string;
  description: string;
  canCreate: boolean;
  canEditColumns: boolean;
  columnsHint?: string | undefined;
  hasBoards: boolean;
  onCreate: () => void;
  onColumns: () => void;
  onBoards: () => void;
}

export function BoardHeader({ title, description, canCreate, canEditColumns, columnsHint, hasBoards, onCreate, onColumns, onBoards }: BoardHeaderProps) {
  const linear = useLinearMenuItem();
  const items: MenuItem[] = [
    ...(linear ? [linear, { type: 'separator' as const }] : []),
    ...(hasBoards ? [{ label: tr('boardsEllipsis'), icon: <Layers />, onSelect: onBoards }] : []),
    { label: tr('columnsEllipsis'), icon: <Columns3 />, onSelect: onColumns, disabled: !canEditColumns, ...(columnsHint ? { hint: columnsHint } : {}) },
  ];
  const menu = (
    <Menu
      align="end"
      items={items}
      trigger={(p) => (
        <Button {...p} ref={p.ref as never} variant="ghost" size="icon" className="text-muted" aria-label={tr('boardSettings')} title={tr('boardSettings')} data-testid="tasks-header-menu">
          <MoreHorizontal className="size-4" />
        </Button>
      )}
    />
  );
  return (
    <header data-page-header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-4 pb-1 sm:px-6 sm:pt-5">
      <TopBarActions>{menu}</TopBarActions>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg sm:text-xl">{title}</h1>
        <p className="truncate text-sm text-muted" title={tr('youPickTheProjectIn')}>
          {description}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="contents md:hidden">{menu}</span>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={onCreate} disabled={!canCreate}>
          {tr('newTask')}
        </Button>
      </div>
    </header>
  );
}

export interface FilterBarProps {
  filters: TaskFilters;
  onChange: (f: TaskFilters) => void;
  source: 'all' | TaskSourceKind;
  onSource: (source: 'all' | TaskSourceKind) => void;
  labels: string[];
  shown: number;
  total: number;
}

const FILTER = 'h-control-sm w-auto max-w-full shrink text-small';

export function FilterBar({ filters, onChange, source, onSource, labels, shown, total }: FilterBarProps) {
  const { options } = useActorLookup();
  const set = (patch: Partial<TaskFilters>) => onChange({ ...filters, ...patch });
  const active = hasActiveFilters(filters) || source !== 'all';
  return (
    <SectionToolbar
      width="full"
      className="py-2.5"
      search={{ value: filters.q, onChange: (q) => set({ q }), placeholder: tr('searchTasks'), label: tr('searchTasks2') }}
      filters={
        <>
          <Select
            value={filters.assignee}
            onChange={(e) => set({ assignee: e.target.value })}
            className={cn(FILTER, filters.assignee !== 'all' && 'border-accent')}
            aria-label={tr('filterAssignee')}
            data-filter-active={filters.assignee !== 'all' || undefined}
          >
            <option value="all">{tr('everyone')}</option>
            <option value="me">{tr('assignedToMe')}</option>
            <option value="none">{tr('unassigned')}</option>
            {(options?.users.length ?? 0) > 0 && (
              <optgroup label={tr('people')}>
                {options!.users.map((u) => (
                  <option key={u.id} value={`user:${u.id}`}>
                    {u.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(options?.agents.length ?? 0) > 0 && (
              <optgroup label={tr('agents')}>
                {options!.agents.map((a) => (
                  <option key={a.id} value={`agent:${a.id}`}>
                    {a.name}
                  </option>
                ))}
              </optgroup>
            )}
          </Select>
          <Select
            value={filters.label}
            onChange={(e) => set({ label: e.target.value })}
            className={cn(FILTER, filters.label !== 'all' && 'border-accent')}
            aria-label={tr('filterLabel')}
            data-filter-active={filters.label !== 'all' || undefined}
          >
            <option value="all">{tr('allLabels')}</option>
            {labels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </Select>
          <Select
            value={source}
            onChange={(e) => onSource(e.target.value as 'all' | TaskSourceKind)}
            className={cn(FILTER, source !== 'all' && 'border-accent')}
            aria-label={tr('filterSource')}
            data-filter-active={source !== 'all' || undefined}
          >
            <option value="all">{tr('anySource')}</option>
            {(Object.keys(SOURCE_LABEL) as TaskSourceKind[]).map((k) => (
              <option key={k} value={k}>
                {SOURCE_LABEL[k]}
              </option>
            ))}
          </Select>
        </>
      }
      actions={
        active && (
          <>
            <span className="shrink-0 font-mono text-xs text-muted tabular-nums">{tr('of', { shown, total })}</span>
            <Button
              variant="ghost"
              size="sm"
              icon={<X className="size-3.5" />}
              onClick={() => {
                onChange(EMPTY_FILTERS);
                onSource('all');
              }}
            >
              {tr('clear')}
            </Button>
          </>
        )
      }
    />
  );
}

function useLinearMenuItem(): MenuItem | null {
  const { hasRole } = useSession();
  const { data } = useLinearStatus();
  const sync = useLinearSync();
  if (!data?.installed) return null;
  const problem = data.error ?? data.lastError;
  const status = problem
    ? `Linear: ${problem}`
    : data.lastSyncAt
      ? data.syncIntervalMinutes
        ? tr('linearLastSyncEvery', { ago: relativeTime(data.lastSyncAt), minutes: data.syncIntervalMinutes })
        : tr('linearLastSync', { ago: relativeTime(data.lastSyncAt) })
      : tr('linearNotSynced');
  const canSync = hasRole('admin') && data.configured;
  return {
    label: (
      <span className="flex min-w-0 flex-col">
        <span>{tr('syncWithLinear')}</span>
        <span className={cn('truncate text-xs', problem ? 'text-danger' : 'text-subtle')}>{status}</span>
      </span>
    ),
    icon: <LinearGlyph className="size-3.5" />,
    ...(canSync ? { hint: <RefreshCw className={cn(sync.isPending && 'animate-spin')} /> } : {}),
    disabled: !canSync || sync.isPending,
    onSelect: () => sync.mutate(),
  };
}
