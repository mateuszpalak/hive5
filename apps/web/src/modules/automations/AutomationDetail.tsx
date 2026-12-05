import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronRight, History, Pencil, Play, Trash2, User as UserIcon, XCircle } from 'lucide-react';
import { DeviceWaitNotice, lazyRecord, PublishButton, useSession, WaitCountdown } from '@/shell';
import { runProvenanceText } from './provenance';
import { Badge, Button, cn, Collapse, ConfirmDialog, EmptyState, ListEmpty, ListGroup, ListSection, PAGE_WIDTH, PageHeader, Spinner, Switch, toast } from '@/ui';
import { useAutomation, useAutomationPoll, useDeleteAutomation, useOptions, usePollAutomationNow, useRunNow, useRuns, useSaveAutomation } from './api';
import { NextRun, RunStatusBadge, RunStatusIcon, TriggerIcon } from './components';
import { ACTION_LABEL, CATCH_UP_OPTIONS, RUN_TRIGGER_LABEL, TRIGGER_LABEL, automationToCatalogFile, describeAction, describePoller, describeTrigger, duration, formatDateTime, timeAgo } from './logic';
import type { RunnerHold } from '@hive/contracts';
import type { AutomationDef, AutomationRunRecord, RunStep } from './types';
import { automationsMessages } from './messages';

const { t, rich } = automationsMessages;

/** Marketplace slug from a name ("Nowy PR → review" → "nowy-pr-review"). */
export function slugOf(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'automatyzacja'
  );
}

/** /automations/$automationId: definition, controls and run history (live). */
export function AutomationDetailPage() {
  const { automationId } = useParams({ strict: false }) as { automationId: string };
  const automation = useAutomation(automationId);
  if (automation.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!automation.data) {
    return (
      <EmptyState
        className="h-full"
        title={t('automationNotFound')}
        description={(automation.error as Error | null)?.message}
        action={
          <Link to="/automations">
            <Button>{t('backToTheList')}</Button>
          </Link>
        }
      />
    );
  }
  return <Detail automation={automation.data} />;
}

function Detail({ automation: a }: { automation: AutomationDef }) {
  const { user, hasRole, projects } = useSession();
  const navigate = useNavigate();
  const options = useOptions();
  const save = useSaveAutomation();
  const runNow = useRunNow();
  const remove = useDeleteAutomation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // matches the server: the current owner or an admin (not the original creator after a hand-over)
  const canEdit = a.ownerId === user.id || hasRole('admin');
  const missing = a.configMissing ?? [];
  const owner = options.data?.members.find((m) => m.id === a.ownerId);
  const lookup = {
    agent: (id: string) => options.data?.agents?.find((x) => x.id === id)?.name,
    workflow: (id: string) => options.data?.workflows?.find((x) => x.id === id)?.name,
    channel: (id: string) => options.data?.channels?.find((x) => x.id === id)?.name,
    project: (id: string) => projects.find((p) => p.id === id)?.name,
  };
  const projectName = a.projectId ? lookup.project(a.projectId) : undefined;

  // the definition: a flat section with one faint well of label / value rows (D69), no card
  const definition = (
    <ListSection title={t('definition')} description={a.description || undefined}>
      <dl className="divide-y divide-border-faint rounded-xl bg-fill text-sm">
        <DefinitionItem label={t('trigger')}>
          <span className="flex items-start gap-2">
            <TriggerIcon kind={a.trigger.kind} className="mt-0.5 text-muted" />
            <span className="min-w-0">
              <span className="block">{describeTrigger(a.trigger, options.data)}</span>
              <span className="text-xs text-muted">{TRIGGER_LABEL[a.trigger.kind]}</span>
            </span>
          </span>
          {a.trigger.kind !== 'schedule' && a.trigger.filter && (
            <code className="mt-2 block rounded-lg border border-border-faint bg-surface p-1.5 font-mono text-[11px] break-all text-muted">{JSON.stringify(a.trigger.filter)}</code>
          )}
          {a.enabled && a.trigger.kind === 'schedule' && (
            <div className="mt-1 pl-6">
              <NextRun iso={a.nextRunAt} />
            </div>
          )}
          {a.trigger.kind === 'schedule' && <p className="mt-1 pl-6 text-xs text-muted">{t('afterServerDowntime', { catchUpLabel: catchUpLabel(a) })}</p>}
          {a.trigger.kind === 'poll' && <PollStatus automation={a} canPoll={canEdit} />}
        </DefinitionItem>
        <DefinitionItem label={t('actions')}>
          <ol className="space-y-1.5">
            {a.actions.map((action, i) => (
              <li key={i} className="flex gap-2">
                <span className="grid size-5 shrink-0 place-items-center rounded-sm bg-surface text-[11px] font-semibold text-muted tabular-nums">{i + 1}</span>
                <span className="min-w-0">
                  <span className="block text-xs text-muted">{ACTION_LABEL[action.kind]}</span>
                  <span className="block truncate">{describeAction(action, lookup)}</span>
                </span>
              </li>
            ))}
          </ol>
        </DefinitionItem>
        <DefinitionItem label={t('onBehalfOf')}>
          <span className="flex items-center gap-2">
            <UserIcon className="size-4 text-muted" aria-hidden />
            {owner?.name ?? '–'}
          </span>
        </DefinitionItem>
        {a.projectId && <DefinitionItem label={t('project')}>{lookup.project(a.projectId) ?? '–'}</DefinitionItem>}
        {a.dedupeKey && (
          <DefinitionItem label={t('deduplicationKey')}>
            <span className="font-mono text-xs">{a.dedupeKey}</span>
          </DefinitionItem>
        )}
      </dl>
    </ListSection>
  );

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        width="medium"
        className="[&>div]:pb-2 sm:[&>div]:pb-2"
        back={
          <Link to="/automations" aria-label={t('backToTheList')} title={t('backToTheList')}>
            <ArrowLeft />
          </Link>
        }
        title={a.name}
        description={describeTrigger(a.trigger, options.data)}
        actions={
          canEdit && (
            <>
              <Switch
                checked={a.enabled}
                disabled={save.isPending}
                label={a.enabled ? t('turnOff') : t('turnOn')}
                onChange={(enabled) => save.mutate({ id: a.id, input: { enabled } }, { onError: (err) => toast.error(t('couldNotChange'), { description: (err as Error).message }) })}
              />
              <Button
                size="sm"
                variant="outline"
                icon={<Play className="size-4" />}
                loading={runNow.isPending}
                onClick={() =>
                  runNow.mutate(
                    { id: a.id },
                    { onSuccess: () => toast.success(t('startedTheResultWillShow')), onError: (err) => toast.error(t('couldNotStart'), { description: (err as Error).message }) },
                  )
                }
              >
                <span className="hidden sm:inline">{t('runNow')}</span>
              </Button>
              <PublishButton
                kind="automation"
                slug={a.catalogSlug ?? slugOf(a.name)}
                name={a.name}
                disabledReason={a.catalogSlug ? t('theAutomationComesFromThe') : undefined}
                build={() => ({
                  kind: 'automation',
                  slug: slugOf(a.name),
                  name: a.name,
                  description: a.description || describeTrigger(a.trigger, options.data),
                  category: 'automation',
                  content: JSON.stringify(automationToCatalogFile(a, { agents: options.data?.agents ?? null, workflows: options.data?.workflows ?? null }), null, 2),
                })}
              />
              <Button size="icon" variant="ghost" aria-label={t('edit')} onClick={() => void navigate({ to: '/automations/$automationId/edit', params: { automationId: a.id } })}>
                <Pencil className="size-4" />
              </Button>
              <Button size="icon" variant="ghost" aria-label={t('delete')} onClick={() => setConfirmDelete(true)}>
                <Trash2 className="size-4" />
              </Button>
            </>
          )
        }
      />
      {/* one row of chips and muted meta under the title, like the run pages; no band under the header */}
      <div className={cn('mx-auto w-full shrink-0 space-y-1.5 px-4 sm:px-6', PAGE_WIDTH.medium)}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Badge tone={a.enabled ? 'success' : 'neutral'}>{a.enabled ? t('on') : t('off')}</Badge>
            {a.lastStatus && <RunStatusBadge status={a.lastStatus} />}
            {projectName && <Badge>{projectName}</Badge>}
            {a.catalogSlug && <Badge>Marketplace</Badge>}
          </span>
          {a.lastRunAt && <span title={formatDateTime(a.lastRunAt)}>{timeAgo(a.lastRunAt)}</span>}
          {a.enabled && <NextRun iso={a.nextRunAt} />}
        </div>
        {/* a marketplace automation with settings still to fill in: a warning chip and a sentence, not a tinted band (D15) */}
        {a.catalogSlug && missing.length > 0 && (
          <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <Badge tone="warning">{t('needsSetup')}</Badge>
            <span className="min-w-0">{rich('fillInSettings', { fields: <strong className="font-medium">{missing.join(', ')}</strong> })}</span>
            {hasRole('admin') && (
              <a href={`/marketplace/item/automation/${a.catalogSlug}?tab=settings`} className="font-medium text-link underline-offset-2 hover:text-link-hover hover:underline">
                {t('openSettings')}
              </a>
            )}
          </p>
        )}
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className={cn('mx-auto grid w-full gap-8 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6', PAGE_WIDTH.medium)}>
          <div className="order-2 min-w-0 lg:order-1">
            <RunHistory automationId={a.id} />
          </div>
          {/* the definition: beside the history (above it on narrow screens), D61 */}
          <aside aria-label={t('automationDefinition')} className="order-1 min-w-0 lg:order-2">
            {definition}
          </aside>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        danger
        loading={remove.isPending}
        title={t('deleteTheAutomation')}
        description={t('andItsRunHistoryWill', { name: a.name })}
        confirmLabel={t('delete')}
        onConfirm={() =>
          remove.mutate(a.id, {
            onSuccess: () => {
              toast.success(t('automationDeleted'));
              void navigate({ to: '/automations' });
            },
            onError: (err) => toast.error(t('couldNotDelete'), { description: (err as Error).message }),
          })
        }
      />
    </div>
  );
}

function RunHistory({ automationId }: { automationId: string }) {
  const [limit, setLimit] = useState(30);
  const runs = useRuns(automationId, limit);
  return (
    // a flat section with the runs as one grouped list (D69), like the run pages' steps
    <ListSection title={t('runHistory')} description={t('consecutiveRunsWithNoChanges')}>
      {runs.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : (runs.data ?? []).length === 0 ? (
        <ListEmpty icon={<History />}>
          <span className="block font-medium text-fg">{t('noRunsYet')}</span>
          {t('runTheAutomationManuallyOr')}
        </ListEmpty>
      ) : (
        <>
          <ListGroup aria-label={t('runHistory')}>
            {runs.data!.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </ListGroup>
          {runs.data!.length >= limit && (
            <div className="text-center">
              <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + 50)}>
                {t('showOlder')}
              </Button>
            </div>
          )}
        </>
      )}
    </ListSection>
  );
}

function RunRow({ run }: { run: AutomationRunRecord }) {
  const [open, setOpen] = useState(false);
  const { user } = useSession();
  const provenance = runProvenanceText(run.provenance, { actor: run.provenance?.actorId === user.id ? t('you') : undefined });
  const hold = (run.status === 'waiting' || run.status === 'blocked') && run.runnerHold ? run.runnerHold : null;
  return (
    <li data-list-row>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-(--motion-exit) outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
      >
        <RunStatusIcon status={run.status} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="font-medium">{formatDateTime(run.startedAt)}</span>
            <span className="text-xs text-muted">
              {RUN_TRIGGER_LABEL[run.triggerKind]}
              {run.triggerEvent ? ` · ${run.triggerEvent}` : ''}
            </span>
            {run.repeatCount > 1 && <Badge title={t('lastAt', { ago: timeAgo(run.lastRepeatAt) })}>×{run.repeatCount}</Badge>}
            {provenance && !provenance.trusted && (
              <Badge tone="warning" title={provenance.authority}>
                {t('withoutOwnerPermissions')}
              </Badge>
            )}
          </span>
          {/* PLQ-574: a run without the owner's device shows the translated reason, not the stored English one */}
          {run.error && !run.runnerHold ? (
            <span className="block truncate text-xs text-danger">{run.error}</span>
          ) : run.status === 'waiting' && run.runnerHold?.state === 'waiting' ? (
            // PLQ-577 (D60, a1): the countdown to the deadline, as on the run page and in chat
            <span className="block truncate text-xs text-muted">
              {t('runStatus.waiting')} · <WaitCountdown deadline={run.runnerHold.deadline} short />
            </span>
          ) : (
            <span className="block truncate text-xs text-muted">{summary(run)}</span>
          )}
        </span>
        <span className="hidden text-xs text-subtle sm:block">{duration(run.startedAt, run.finishedAt)}</span>
        {open ? <ChevronDown className="size-4 text-subtle" /> : <ChevronRight className="size-4 text-subtle" />}
      </button>
      <Collapse open={open}>
        <div className="space-y-3 border-t border-border-faint px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* PLQ-577: the device notice below carries the state */}
            {!hold && <RunStatusBadge status={run.status} />}
            {run.dedupeKey && <span className="font-mono text-[11px] text-muted">{t('key', { dedupeKey: run.dedupeKey })}</span>}
          </div>
          {hold && <RunnerHoldNotice automationId={run.automationId} hold={hold} />}
          {provenance && (
            <p className="text-xs text-muted" data-testid="run-provenance">
              <span className="font-medium text-fg">{t('cause')}</span> {provenance.label}
              <span className={cn('block', provenance.trusted ? 'text-muted' : 'text-warning')}>{provenance.authority}</span>
            </p>
          )}
          {run.steps.length > 0 && (
            <ol className="divide-y divide-border-faint rounded-lg border border-border-faint bg-surface">
              {run.steps.map((s) => (
                <StepRow key={s.index} step={s} />
              ))}
            </ol>
          )}
          {run.output && 'message' in run.output && <p className="text-sm text-muted">{String(run.output['message'])}</p>}
          <details className="text-xs">
            <summary className="cursor-pointer text-muted">{t('triggerData')}</summary>
            <pre className="mt-2 max-h-72 overflow-auto rounded-lg border border-border-faint bg-surface p-2 font-mono text-[11px] whitespace-pre-wrap">
              {JSON.stringify(run.triggerPayload, null, 2)}
            </pre>
          </details>
        </div>
      </Collapse>
    </li>
  );
}

const STEP_STATUS = lazyRecord(['succeeded', 'failed', 'no_changes', 'skipped'], (s) => t(`stepStatus.${s}`));

const RUN_LINK = 'inline-flex min-h-control-sm items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline pointer-coarse:min-h-control-md';

function StepRow({ step }: { step: RunStep }) {
  const out = step.output ?? {};
  const result = typeof out['result'] === 'string' ? out['result'] : null;
  const task = out['task'] as { number?: number; title?: string } | undefined;
  return (
    <li className="px-3 py-2.5">
      <div className="flex items-center gap-2 text-sm">
        <span className="grid size-5 place-items-center rounded-sm bg-fill text-[11px] font-semibold text-muted tabular-nums">{step.index + 1}</span>
        <span className="flex-1 font-medium">{ACTION_LABEL[step.kind]}</span>
        {/* the step's state is a chip (D15) */}
        <Badge tone={step.status === 'failed' ? 'danger' : step.status === 'succeeded' ? 'success' : 'neutral'}>{STEP_STATUS[step.status]}</Badge>
      </div>
      {step.error && (
        <p className="mt-1 flex items-start gap-1.5 text-xs text-fg">
          <XCircle className="mt-px size-3.5 shrink-0 text-danger" aria-hidden />
          <span className="min-w-0 break-words">{step.error}</span>
        </p>
      )}
      {task?.title && <p className="mt-1 text-xs text-muted">{t('task', { number: task.number ?? '', title: task.title })}</p>}
      {/* PLQ-542: the run behind the step is one click away (e.g. the merged code review findings of the PR review workflow) */}
      {typeof out['workflowRunId'] === 'string' && (
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
          {t('workflowRun')} <span className="font-mono">{out['workflowRunId'].slice(0, 8)}</span>
          <Link to="/workflows/runs/$runId" params={{ runId: out['workflowRunId'] }} className={RUN_LINK}>
            {t('openRun')}
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </p>
      )}
      {typeof out['agentRunId'] === 'string' && (
        <p className="mt-1 text-xs">
          <Link to="/agents/runs/$runId" params={{ runId: out['agentRunId'] }} className={RUN_LINK}>
            {t('openAgentRun')}
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </p>
      )}
      {result && <p className="mt-1 line-clamp-4 text-xs whitespace-pre-wrap text-muted">{result}</p>}
    </li>
  );
}

function summary(run: AutomationRunRecord): string {
  if (run.status === 'running') return t('inProgress');
  // PLQ-574 (D60, a1): an automatic start without the owner's device
  const hold = run.runnerHold;
  if (run.status === 'waiting' && hold?.state === 'waiting') {
    const waits = t('runnerHold.waiting', { deadline: formatDateTime(hold.deadline) });
    return hold.coalesced ? `${waits} ${t('runnerHold.coalesced', { count: hold.coalesced })}` : waits;
  }
  if (run.status === 'blocked' && hold?.state === 'blocked') return t(`runnerHold.${hold.reason}`);
  if (run.status === 'no_changes') return run.output && 'reason' in run.output && run.output['reason'] === 'duplicate' ? t('alreadyHandledBefore') : t('noChangesNothingWasPublished');
  const done = run.steps.filter((s) => s.status === 'succeeded').length;
  return t('actionsDone', { done, count: run.steps.length });
}

/** one label / value row of the definition well */
function DefinitionItem({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="px-4 py-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-1 min-w-0">{children}</dd>
    </div>
  );
}

function catchUpLabel(a: AutomationDef): string {
  const policy = a.trigger.kind === 'schedule' ? (a.trigger.catchUp ?? 'once') : 'once';
  return (CATCH_UP_OPTIONS.find((o) => o.value === policy)?.label ?? '').toLowerCase();
}

/** Poll trigger: last poll, errors, "Check now". */
function PollStatus({ automation, canPoll }: { automation: AutomationDef; canPoll: boolean }) {
  const poll = useAutomationPoll(automation.id);
  const pollNow = usePollAutomationNow();
  const state = poll.data;
  if (!state) return null;
  return (
    <div className="mt-1 space-y-1.5 pl-6">
      <p className={state.lastError ? 'text-xs text-danger' : 'text-xs text-muted'}>{describePoller(state)}</p>
      {canPoll && automation.enabled && (
        <Button
          size="sm"
          variant="outline"
          loading={pollNow.isPending}
          onClick={() =>
            pollNow.mutate(automation.id, {
              onSuccess: (r) => (r.error ? toast.error(t('pollingFailed'), { description: r.error }) : toast.success(r.fired ? t('firedCount', { fired: r.fired }) : t('noNewItems'))),
              onError: (err) => toast.error(t('pollingFailed'), { description: (err as Error).message }),
            })
          }
        >
          {t('checkNow')}
        </Button>
      )}
    </div>
  );
}

/**
 * PLQ-577 (D60, a1): an automatic start without a device of the owner, in the same notice as the run
 * page, chat and workflow steps. An automation run has no agent run yet, so there is nothing to hand
 * off: the way out is a device of the owner or another "Where to run".
 */
function RunnerHoldNotice({ automationId, hold }: { automationId: string; hold: RunnerHold }) {
  const where = hold.state === 'blocked' && hold.reason !== 'no_device' && hold.reason !== 'timeout';
  return (
    <DeviceWaitNotice
      state={hold.state}
      deadline={hold.state === 'waiting' ? hold.deadline : null}
      noDevice={hold.state === 'blocked' && hold.reason === 'no_device'}
      handOff={false}
      data-testid="automation-runner-hold"
      actions={
        where ? (
          <Link to="/automations/$automationId/edit" params={{ automationId }} className={RUN_LINK}>
            {t('runnerHold.changeWhere')}
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        ) : null
      }
    >
      {hold.state === 'waiting' ? t('runnerHold.waitingShort') : t(`runnerHold.${hold.reason}`)}
      {hold.state === 'waiting' && hold.coalesced ? <span className="block text-xs text-muted">{t('runnerHold.coalesced', { count: hold.coalesced })}</span> : null}
    </DeviceWaitNotice>
  );
}
