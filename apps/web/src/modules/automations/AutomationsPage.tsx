import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { Bug, CircleAlert, GitPullRequest, ListChecks, Newspaper, Plus, Power, Settings2, Zap } from 'lucide-react';
import { ProjectScopeSelect, useProjectScope, useSession } from '@/shell';
import { Avatar, Badge, Button, ListEmpty, ListGroup, ListRow, NavTabs, PageHeader, SectionToolbar, Spinner, Switch, cn, toast } from '@/ui';
import { useAutomations, useOptions, useSaveAutomation } from './api';
import { NextRun, RunStatusIcon, TriggerIcon } from './components';
import { RUN_STATUS, TEMPLATES, describeTrigger, timeAgo, type TemplateId } from './logic';
import type { AutomationsFilter } from './views';
import type { AutomationDef } from './types';
import { automationsMessages } from './messages';

const { t: tr } = automationsMessages;

const TEMPLATE_ICONS: Record<TemplateId, typeof Bug> = { digest: Newspaper, sentry: Bug, review: GitPullRequest };

type Filter = AutomationsFilter;

/** /automations: list of the org's automations with status, toggles and quick-start templates. */
export function AutomationsPage() {
  const { project, projects, user, hasRole } = useSession();
  const automations = useAutomations();
  const options = useOptions();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // the view is in the URL (`?filter=`): a tab of the screen (D59)
  const search = useSearch({ strict: false }) as { filter?: Filter };
  const filter: Filter = search.filter ?? 'all';
  // PLQ-609: the current project (an automation without a project belongs to every project), all projects or no project
  const scope = useProjectScope();

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (automations.data ?? [])
      .filter((a) => scope.matches(a.projectId, { withUnscoped: true }))
      .filter((a) => (filter === 'enabled' ? a.enabled : filter === 'failing' ? a.lastStatus === 'failed' : true))
      .filter((a) => !q || a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q));
  }, [automations.data, scope, filter, query]);

  // the same project scope as the list
  const failing = (automations.data ?? []).filter((a) => scope.matches(a.projectId, { withUnscoped: true }) && a.lastStatus === 'failed').length;
  const member = (id: string) => options.data?.members.find((m) => m.id === id);

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={tr('automations')}
        description={tr('routinesRunByASchedule')}
        actions={
          <>
            {hasRole('admin') && (
              <Link to="/settings" search={{ tab: 'automations-integrations' } as never} className="hidden sm:block">
                <Button variant="ghost" icon={<Settings2 className="size-4" />}>
                  {tr('integrations')}
                </Button>
              </Link>
            )}
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/automations/new' })}>
              {tr('newAutomation')}
            </Button>
          </>
        }
      />
      <NavTabs<Filter>
        label={tr('automations')}
        value={filter}
        items={[
          { id: 'all', label: tr('all'), icon: <ListChecks />, to: '/automations' },
          { id: 'enabled', label: tr('on2'), icon: <Power />, to: '/automations', search: { filter: 'enabled' } },
          { id: 'failing', label: tr('failing', { value: failing ? ` (${failing})` : '' }), icon: <CircleAlert />, to: '/automations', search: { filter: 'failing' } },
        ]}
      />
      {(automations.data ?? []).length > 0 && (
        <SectionToolbar
          search={{ value: query, onChange: setQuery, placeholder: tr('searchAutomations'), label: tr('search') }}
          filters={<ProjectScopeSelect state={scope} />}
          below={project && scope.scope === 'current' && <p className="text-xs text-muted">{tr('showingAutomationsOfTheProject', { name: project.name })}</p>}
        />
      )}

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl space-y-4 p-4 sm:p-6">
          {automations.isLoading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : automations.isError ? (
            <ListEmpty icon={<Zap />} action={<Button onClick={() => void automations.refetch()}>{tr('tryAgain')}</Button>}>
              {tr('couldNotLoadTheAutomations')}: {(automations.error as Error).message}
            </ListEmpty>
          ) : (automations.data ?? []).length === 0 ? (
            <>
              <ListEmpty
                icon={<Zap />}
                action={
                  <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => void navigate({ to: '/automations/new' })}>
                    {tr('newAutomation')}
                  </Button>
                }
              >
                {tr('startFromAReadyTemplate')}
              </ListEmpty>
              <Templates />
            </>
          ) : (
            <>
              {visible.length === 0 ? (
                <ListEmpty>{tr('nothingMatchesTheFilters')}</ListEmpty>
              ) : (
                <ListGroup aria-label={tr('automations')}>
                  {visible.map((a) => (
                    <AutomationRow
                      key={a.id}
                      automation={a}
                      triggerLabel={describeTrigger(a.trigger, options.data)}
                      projectName={projects.find((p) => p.id === a.projectId)?.name}
                      owner={member(a.ownerId)}
                      canEdit={a.ownerId === user.id || a.createdBy === user.id || hasRole('admin')}
                    />
                  ))}
                </ListGroup>
              )}
              <Templates compact />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function AutomationRow({
  automation: a,
  triggerLabel,
  projectName,
  owner,
  canEdit,
}: {
  automation: AutomationDef;
  triggerLabel: string;
  projectName: string | undefined;
  /** PLQ-633: the owner's name and photo (the Google avatar), not just initials */
  owner: { name: string; avatarUrl: string | null } | undefined;
  canEdit: boolean;
}) {
  const save = useSaveAutomation();
  const lastRun = (
    <span className="inline-flex shrink-0 items-center gap-1">
      <RunStatusIcon status={a.lastStatus} className="size-3" />
      {a.lastRunAt ? `${a.lastStatus ? RUN_STATUS[a.lastStatus].label : ''} · ${timeAgo(a.lastRunAt)}` : tr('notRunYet')}
    </span>
  );
  // a row of the grouped list (D69, like a code editor's Automations): the trigger in a quiet tile, the name and
  // the trigger on the left, the last run, the owner and the switch on the right; the whole row opens it
  return (
    <ListRow
      to="/automations/$automationId"
      params={{ automationId: a.id }}
      label={a.name}
      leading={
        <span className={cn('card-quiet-icon', !a.enabled && 'text-subtle')}>
          <TriggerIcon kind={a.trigger.kind} />
        </span>
      }
      title={<span className={cn(!a.enabled && 'text-muted')}>{a.name}</span>}
      titleExtra={
        <>
          {projectName && <Badge className="max-sm:hidden">{projectName}</Badge>}
          {a.catalogSlug && <Badge className="max-sm:hidden">Marketplace</Badge>}
          {a.catalogSlug && (a.configMissing?.length ?? 0) > 0 && <Badge tone="warning">{tr('needsSetup')}</Badge>}
        </>
      }
      description={
        <span className="inline-flex max-w-full items-center gap-x-3">
          <span className="truncate">{triggerLabel}</span>
          {a.enabled && (
            <span className="shrink-0 max-sm:hidden">
              <NextRun iso={a.nextRunAt} />
            </span>
          )}
          {/* on a phone the last run stays on the second line; from sm up it sits on the right */}
          <span className="inline-flex shrink-0 items-center gap-1 sm:hidden">
            <RunStatusIcon status={a.lastStatus} className="size-3" />
            {a.lastRunAt ? timeAgo(a.lastRunAt) : tr('notRunYet')}
          </span>
        </span>
      }
      meta={
        <>
          <span className="max-sm:hidden">{lastRun}</span>
          {owner && (
            <span className="hidden md:block" title={tr('runsOnBehalfOf2', { ownerName: owner.name })}>
              <Avatar name={owner.name} src={owner.avatarUrl} size="sm" />
            </span>
          )}
          {canEdit ? (
            <Switch
              checked={a.enabled}
              disabled={save.isPending}
              label={a.enabled ? tr('turnTheAutomationOff') : tr('turnTheAutomationOn')}
              onChange={(enabled) =>
                save.mutate(
                  { id: a.id, input: { enabled } },
                  { onSuccess: () => toast.success(enabled ? tr('turnedOn') : tr('turnedOff')), onError: (err) => toast.error(tr('couldNotChange'), { description: (err as Error).message }) },
                )
              }
            />
          ) : (
            // someone who may not change it sees the state as a chip, not a dead switch
            <Badge tone={a.enabled ? 'success' : 'neutral'}>{a.enabled ? tr('on') : tr('off')}</Badge>
          )}
        </>
      }
    />
  );
}

function Templates({ compact }: { compact?: boolean }) {
  // the quick-start templates: a short grouped list (D69); each row opens the editor with the template
  return (
    <ListGroup label={tr('templates')} className="pt-2">
      {(Object.keys(TEMPLATES) as TemplateId[]).map((id) => {
        const t = TEMPLATES[id];
        const Icon = TEMPLATE_ICONS[id];
        return (
          <ListRow
            key={id}
            to="/automations/new"
            search={{ template: id }}
            leading={
              <span className="card-quiet-icon">
                <Icon className="size-4" aria-hidden />
              </span>
            }
            title={t.title}
            {...(compact ? {} : { description: t.description })}
            meta={<Plus className="size-4 text-subtle" aria-hidden />}
          />
        );
      })}
    </ListGroup>
  );
}
