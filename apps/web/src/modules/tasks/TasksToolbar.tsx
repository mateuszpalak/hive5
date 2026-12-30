import { Columns3, Layers, ListFilter, MoreHorizontal, Plus, RefreshCw, X } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import type { TaskSourceKind } from '@hive/contracts';
import { TopBarActions, useMediaQuery, usePanelCollapsed, useSession } from '@/shell';
import { Button, Field, Menu, Popover, SectionToolbar, Select, cn, type MenuItem } from '@/ui';
import { linearProjectMessages } from './linear-projects.messages';
import { useLinearStatus, useLinearSync } from './api';
import { relativeTime, SOURCE_LABEL } from './format';
import { EMPTY_FILTERS, hasActiveFilters, type LinearProjectOption, type TaskFilters } from './logic';
import { LinearGlyph, useActorLookup } from './parts';
import { parseActorKey } from './pickers';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export interface BoardHeaderProps {
  title: string;
  projectName: string;
  canCreate: boolean;
  canEditColumns: boolean;
  columnsHint?: string | undefined;
  hasBoards: boolean;
  onCreate: () => void;
  onColumns: () => void;
  onBoards: () => void;
}

export function BoardHeader({ title, projectName, canCreate, canEditColumns, columnsHint, hasBoards, onCreate, onColumns, onBoards }: BoardHeaderProps) {
  const linear = useLinearMenuItem();
  const [panelCollapsed] = usePanelCollapsed();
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
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 className="truncate text-lg sm:text-xl">{title}</h1>
        {projectName !== title && (
          <p className={cn('min-w-0 truncate text-sm text-muted', !panelCollapsed && 'md:hidden')} title={tr('youPickTheProjectIn')}>
            {projectName}
          </p>
        )}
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
  linearProjects: LinearProjectOption[];
  shown: number;
  total: number;
}

const PHONE_QUERY = '(max-width: 639px)';

interface FilterChip {
  key: string;
  label: string;
  remove: () => void;
}

const linearProjectName = (project: LinearProjectOption | undefined) => project?.name ?? linearProjectMessages.t('noLinearProject');

function useFilterChips({ filters, onChange, source, onSource, linearProjects }: Pick<FilterBarProps, 'filters' | 'onChange' | 'source' | 'onSource' | 'linearProjects'>): FilterChip[] {
  const { name } = useActorLookup();
  const assigneeLabel = () => {
    if (filters.assignee === 'me') return tr('assignedToMe');
    const actor = parseActorKey(filters.assignee);
    return actor ? name(actor.kind, actor.id) : tr('unassigned');
  };
  return [
    ...(filters.assignee !== 'all' ? [{ key: 'assignee', label: assigneeLabel(), remove: () => onChange({ ...filters, assignee: 'all' }) }] : []),
    ...(filters.label !== 'all' ? [{ key: 'label', label: filters.label, remove: () => onChange({ ...filters, label: 'all' }) }] : []),
    ...(filters.linearProject !== 'all'
      ? [{ key: 'linearProject', label: linearProjectName(linearProjects.find((p) => p.id === filters.linearProject)), remove: () => onChange({ ...filters, linearProject: 'all' }) }]
      : []),
    ...(source !== 'all' ? [{ key: 'source', label: SOURCE_LABEL[source], remove: () => onSource('all') }] : []),
  ];
}

export function FilterBar({ filters, onChange, source, onSource, labels, linearProjects, shown, total }: FilterBarProps) {
  const phone = useMediaQuery(PHONE_QUERY);
  const chips = useFilterChips({ filters, onChange, source, onSource, linearProjects });
  const count = hasActiveFilters({ ...filters, source }) && <span className="shrink-0 font-mono text-xs text-muted tabular-nums">{tr('of', { shown, total })}</span>;
  const button = (
    <FilterPopover filters={filters} onChange={onChange} source={source} onSource={onSource} labels={labels} linearProjects={linearProjects} active={chips.length} align={phone ? 'end' : 'start'} />
  );
  return (
    <SectionToolbar
      width="full"
      className="py-2.5"
      search={{ value: filters.q, onChange: (q) => onChange({ ...filters, q }), placeholder: tr('searchTasks'), label: tr('searchTasks2') }}
      filters={phone ? undefined : button}
      actions={
        phone ? (
          <>
            {count}
            {button}
          </>
        ) : (
          count
        )
      }
      below={
        chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => (
              <Button key={chip.key} size="sm" className="max-w-60 shrink" aria-label={tr('removeFilter', { label: chip.label })} onClick={chip.remove}>
                <span className="truncate">{chip.label}</span>
                <X className="size-3 shrink-0 text-subtle" aria-hidden />
              </Button>
            ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange({ ...EMPTY_FILTERS, q: filters.q });
                onSource('all');
              }}
            >
              {tr('clear')}
            </Button>
          </div>
        )
      }
    />
  );
}

function FilterPopover({
  filters,
  onChange,
  source,
  onSource,
  labels,
  linearProjects,
  active,
  align,
}: Pick<FilterBarProps, 'filters' | 'onChange' | 'source' | 'onSource' | 'labels' | 'linearProjects'> & { active: number; align: 'start' | 'end' }) {
  const { options } = useActorLookup();
  const set = (patch: Partial<TaskFilters>) => onChange({ ...filters, ...patch });
  return (
    <Popover
      label={tr('filter')}
      align={align}
      className="w-64 p-3"
      trigger={(p) => (
        <Button {...p} variant="ghost" icon={<ListFilter className="size-3.5" />} className={cn('px-2', active > 0 && 'text-ink')} data-testid="tasks-filter">
          {tr('filter')}
          {active > 0 && <span className="font-mono text-xs tabular-nums">{active}</span>}
        </Button>
      )}
    >
      <div className="flex flex-col gap-3">
        <Field label={tr('assignee')}>
          {(p) => (
            <Select {...p} value={filters.assignee} onChange={(e) => set({ assignee: e.target.value })}>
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
          )}
        </Field>
        <Field label={tr('labels')}>
          {(p) => (
            <Select {...p} value={filters.label} onChange={(e) => set({ label: e.target.value })}>
              <option value="all">{tr('allLabels')}</option>
              {labels.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {(linearProjects.length > 1 || filters.linearProject !== 'all') && (
          <Field label={linearProjectMessages.t('linearProject')}>
            {(p) => (
              <Select {...p} value={filters.linearProject} onChange={(e) => set({ linearProject: e.target.value })}>
                <option value="all">{linearProjectMessages.t('allLinearProjects')}</option>
                {linearProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {linearProjectName(project)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label={tr('filterSource')}>
          {(p) => (
            <Select {...p} value={source} onChange={(e) => onSource(e.target.value as 'all' | TaskSourceKind)}>
              <option value="all">{tr('anySource')}</option>
              {(Object.keys(SOURCE_LABEL) as TaskSourceKind[]).map((k) => (
                <option key={k} value={k}>
                  {SOURCE_LABEL[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </Popover>
  );
}

function useLinearMenuItem(): MenuItem | null {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const { data } = useLinearStatus();
  const sync = useLinearSync();
  if (!data?.installed) return null;
  if (data.setupNeeded) {
    const admin = hasRole('admin');
    return {
      label: (
        <span className="flex min-w-0 flex-col">
          <span>{linearProjectMessages.t('finishSetup')}</span>
          <span className="text-xs text-subtle">{linearProjectMessages.t(admin ? 'setupNeeded' : 'setupByAdmin')}</span>
        </span>
      ),
      icon: <LinearGlyph className="size-3.5" />,
      disabled: !admin,
      onSelect: () => void navigate({ to: '/settings', search: { tab: 'automations-integrations', integration: 'linear' } } as never),
    };
  }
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
