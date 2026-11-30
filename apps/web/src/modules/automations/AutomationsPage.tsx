import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Bug, GitPullRequest, Newspaper, Plus, Search, Settings2, Zap } from 'lucide-react';
import { useSectionSidebarOpen, useSession } from '@/shell';
import { Avatar, Badge, Button, EmptyState, ILLUSTRATIONS, Input, PageHeader, Spinner, Switch, cn, toast } from '@/ui';
import { useAutomations, useOptions, useSaveAutomation } from './api';
import { NextRun, RunStatusIcon, TriggerIcon } from './components';
import { RUN_STATUS, TEMPLATES, describeTrigger, timeAgo, type TemplateId } from './logic';
import type { AutomationsFilter } from './Sidebar';
import type { AutomationDef } from './types';
import { automationsMessages } from './messages';

const { t: tr } = automationsMessages;

const TEMPLATE_ICONS: Record<TemplateId, typeof Bug> = { digest: Newspaper, sentry: Bug, review: GitPullRequest };

type Filter = AutomationsFilter;

/** /automations — list of the org's automations with status, toggles and quick-start templates. */
export function AutomationsPage() {
  const { project, projects, user, hasRole } = useSession();
  const automations = useAutomations();
  const options = useOptions();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // the view is in the URL (`?filter=`): the Automatyzacje section sidebar sets it on desktop (PLQ-445)
  const search = useSearch({ strict: false }) as { filter?: Filter };
  const filter: Filter = search.filter ?? 'all';
  const setFilter = (f: Filter) => void navigate({ to: '/automations', search: (f === 'all' ? {} : { filter: f }) as never, replace: true });
  const sidebarOpen = useSectionSidebarOpen();

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (automations.data ?? [])
      .filter((a) => !project || !a.projectId || a.projectId === project.id)
      .filter((a) => (filter === 'enabled' ? a.enabled : filter === 'failing' ? a.lastStatus === 'failed' : true))
      .filter((a) => !q || a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q));
  }, [automations.data, project, filter, query]);

  const failing = (automations.data ?? []).filter((a) => a.lastStatus === 'failed').length;
  const memberName = (id: string) => options.data?.members.find((m) => m.id === id)?.name;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<Zap />}
        title={tr('automations')}
        description={tr('routinesRunByASchedule')}
        actions={
          <>
            {hasRole('admin') && (
              <Link to="/settings" search={{ tab: 'automations-integrations' } as never} className="hidden sm:block">
                <Button variant="ghost" size="sm" icon={<Settings2 className="size-4" />}>
                  {tr('integrations')}
                </Button>
              </Link>
            )}
            <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/automations/new' })}>
              {tr('newAutomation')}
            </Button>
          </>
        }
      />

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6">
          {automations.isLoading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : automations.isError ? (
            <EmptyState
              icon={<Zap />}
              title={tr('couldNotLoadTheAutomations')}
              description={(automations.error as Error).message}
              action={<Button onClick={() => void automations.refetch()}>{tr('tryAgain')}</Button>}
            />
          ) : (automations.data ?? []).length === 0 ? (
            <>
              <EmptyState illustration={ILLUSTRATIONS.bee} title={tr('noAutomations')} description={tr('startFromAReadyTemplate')} />
              <Templates />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-48 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
                  <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('searchAutomations')} className="pl-9" aria-label={tr('search')} />
                </div>
                <div className={cn('flex gap-1 rounded-lg bg-surface-2 p-1', sidebarOpen && 'md:hidden')} role="group" aria-label={tr('filter')}>
                  {(
                    [
                      ['all', tr('all')],
                      ['enabled', tr('on2')],
                      ['failing', tr('failing', { value: failing ? ` (${failing})` : '' })],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={filter === id}
                      onClick={() => setFilter(id)}
                      className={cn('rounded-md px-2.5 py-1 text-sm font-medium transition-colors', filter === id ? 'bg-surface text-fg shadow-sm' : 'text-muted hover:text-fg')}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              {project && <p className="text-xs text-muted">{tr('showingAutomationsOfTheProject', { name: project.name })}</p>}

              {visible.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted">{tr('nothingMatchesTheFilters')}</p>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
                  {visible.map((a) => (
                    <AutomationRow
                      key={a.id}
                      automation={a}
                      triggerLabel={describeTrigger(a.trigger, options.data)}
                      projectName={projects.find((p) => p.id === a.projectId)?.name}
                      ownerName={memberName(a.ownerId)}
                      canEdit={a.ownerId === user.id || a.createdBy === user.id || hasRole('admin')}
                    />
                  ))}
                </ul>
              )}
              <Templates compact />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function AutomationRow({
  automation: a,
  triggerLabel,
  projectName,
  ownerName,
  canEdit,
}: {
  automation: AutomationDef;
  triggerLabel: string;
  projectName: string | undefined;
  ownerName: string | undefined;
  canEdit: boolean;
}) {
  const save = useSaveAutomation();
  return (
    <li className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2/60">
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg', a.enabled ? 'bg-accent-soft text-accent-hover dark:text-accent' : 'bg-surface-2 text-subtle')}>
        <TriggerIcon kind={a.trigger.kind} />
      </span>
      <Link to="/automations/$automationId" params={{ automationId: a.id }} className="min-w-0 flex-1 rounded focus-visible:outline-2 focus-visible:outline-accent">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className={cn('truncate font-medium', !a.enabled && 'text-muted')}>{a.name}</span>
          {projectName && <Badge>{projectName}</Badge>}
          {a.catalogSlug && <Badge>Marketplace</Badge>}
          {a.catalogSlug && (a.configMissing?.length ?? 0) > 0 && <Badge tone="warning">{tr('needsSetup')}</Badge>}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
          <span className="truncate">{triggerLabel}</span>
          <span className="inline-flex items-center gap-1">
            <RunStatusIcon status={a.lastStatus} className="size-3" />
            {a.lastRunAt ? `${a.lastStatus ? RUN_STATUS[a.lastStatus].label : ''} · ${timeAgo(a.lastRunAt)}` : tr('notRunYet')}
          </span>
          {a.enabled && <NextRun iso={a.nextRunAt} />}
        </div>
      </Link>
      {ownerName && (
        <span className="hidden md:block" title={tr('runsOnBehalfOf2', { ownerName })}>
          <Avatar name={ownerName} size="sm" />
        </span>
      )}
      <Switch
        checked={a.enabled}
        disabled={!canEdit || save.isPending}
        label={a.enabled ? tr('turnTheAutomationOff') : tr('turnTheAutomationOn')}
        onChange={(enabled) =>
          save.mutate(
            { id: a.id, input: { enabled } },
            { onSuccess: () => toast.success(enabled ? tr('turnedOn') : tr('turnedOff')), onError: (err) => toast.error(tr('couldNotChange'), { description: (err as Error).message }) },
          )
        }
      />
    </li>
  );
}

function Templates({ compact }: { compact?: boolean }) {
  const navigate = useNavigate();
  return (
    <div className="space-y-2">
      <h2 className={cn('font-semibold', compact ? 'text-sm text-muted' : 'text-base')}>{tr('templates')}</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        {(Object.keys(TEMPLATES) as TemplateId[]).map((id) => {
          const t = TEMPLATES[id];
          const Icon = TEMPLATE_ICONS[id];
          return (
            <button
              key={id}
              type="button"
              onClick={() => void navigate({ to: '/automations/new', search: { template: id } as never })}
              className="group flex gap-3 rounded-xl border border-border bg-surface p-3 text-left transition-colors hover:border-accent"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted group-hover:text-accent">
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium">{t.title}</span>
                {!compact && <span className="mt-0.5 block text-xs text-muted">{t.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
