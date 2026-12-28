import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, ChevronDown, ChevronRight, History, XCircle } from 'lucide-react';
import type { RunnerHold } from '@hive/contracts';
import { DeviceWaitNotice, lazyRecord, useSession, WaitCountdown } from '@/shell';
import { Badge, Button, cn, Collapse, ListEmpty, Spinner } from '@/ui';
import { useRuns } from '../api';
import { RunDot } from '../AutomationList';
import { RunStatusBadge } from '../components';
import { runProvenanceText } from '../provenance';
import { ACTION_LABEL, RUN_STATUS, RUN_TRIGGER_LABEL, duration, formatDateTime, timeAgo } from '../logic';
import type { AutomationRunRecord, RunStep } from '../types';
import { automationsMessages } from '../messages';
import { guardedRunText } from '../trigger-events';

const { t } = automationsMessages;

export function RunHistory({ automationId }: { automationId: string }) {
  const [limit, setLimit] = useState(30);
  const runs = useRuns(automationId, limit);
  const list = runs.data ?? [];
  return (
    <section aria-labelledby="automation-run-history" className="min-w-0">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line pb-2">
        <h2 id="automation-run-history" className="flex-1 text-sm font-semibold">
          {t('runHistory')}
        </h2>
        <p className="text-small text-subtle">{t('consecutiveRunsWithNoChanges')}</p>
      </div>
      {runs.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : list.length === 0 ? (
        <ListEmpty title={t('noRunsYet')} icon={<History />} className="mt-3">
          {t('runTheAutomationManuallyOr')}
        </ListEmpty>
      ) : (
        <>
          <ul role="list" aria-label={t('runHistory')}>
            {list.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </ul>
          {list.length >= limit && (
            <div className="pt-2">
              <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + 50)}>
                {t('showOlder')}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function RunLine({ run, source }: { run: AutomationRunRecord; source: string }) {
  if (run.error && !run.runnerHold) {
    return (
      <span className="block truncate text-small text-muted" title={run.error}>
        {source} · <span className="text-danger">{run.error}</span>
      </span>
    );
  }
  if (run.status === 'waiting' && run.runnerHold?.state === 'waiting') {
    return (
      <span className="block truncate text-small text-muted">
        {source} · {t('runStatus.waiting')} · <WaitCountdown deadline={run.runnerHold.deadline} short />
      </span>
    );
  }
  return <span className="block truncate text-small text-muted">{`${source} · ${summary(run)}`}</span>;
}

function linkedRun(run: AutomationRunRecord): { to: '/agents/runs/$runId' | '/workflows/runs/$runId'; runId: string } | null {
  for (const step of run.steps) {
    const out = step.output ?? {};
    if (typeof out['agentRunId'] === 'string') return { to: '/agents/runs/$runId', runId: out['agentRunId'] };
    if (typeof out['workflowRunId'] === 'string') return { to: '/workflows/runs/$runId', runId: out['workflowRunId'] };
  }
  return null;
}

function RunRow({ run }: { run: AutomationRunRecord }) {
  const [open, setOpen] = useState(false);
  const { user } = useSession();
  const provenance = runProvenanceText(run.provenance, { actor: run.provenance?.actorId === user.id ? t('you') : undefined });
  const hold = (run.status === 'waiting' || run.status === 'blocked') && run.runnerHold ? run.runnerHold : null;
  const source = `${RUN_TRIGGER_LABEL[run.triggerKind]}${run.triggerEvent ? ` · ${run.triggerEvent}` : ''}`;
  const target = linkedRun(run);
  return (
    <li data-list-row className="border-b border-line">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-sm px-1 py-1.5 text-left transition-colors outline-none hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
        >
          <RunDot status={run.status} />
          <span className="flex w-28 shrink-0 items-center gap-1.5 text-sm sm:w-36">
            <span className="truncate">{RUN_STATUS[run.status].label}</span>
            {run.repeatCount > 1 && (
              <span className="font-mono text-xs text-subtle" title={t('lastAt', { ago: timeAgo(run.lastRepeatAt) })}>
                ×{run.repeatCount}
              </span>
            )}
          </span>
          <span className="min-w-0 flex-1">
            <RunLine run={run} source={source} />
          </span>
          {provenance && !provenance.trusted && (
            <Badge tone="warning" title={provenance.authority} className="max-sm:hidden">
              {t('withoutOwnerPermissions')}
            </Badge>
          )}
          <span className="hidden w-24 shrink-0 font-mono text-xs text-subtle sm:block" title={formatDateTime(run.startedAt)}>
            {timeAgo(run.startedAt)}
          </span>
          {open ? <ChevronDown className="size-4 shrink-0 text-subtle" aria-hidden /> : <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />}
        </button>
        {target && (
          <Link
            to={target.to}
            params={{ runId: target.runId }}
            className="inline-flex min-h-control-sm shrink-0 items-center px-1 text-xs text-muted underline-offset-2 hover:text-ink hover:underline max-sm:hidden"
          >
            {t('openRun')}
          </Link>
        )}
      </div>
      <Collapse open={open}>
        <RunDetails run={run} hold={hold} provenance={provenance} />
      </Collapse>
    </li>
  );
}

function RunDetails({ run, hold, provenance }: { run: AutomationRunRecord; hold: RunnerHold | null; provenance: ReturnType<typeof runProvenanceText> }) {
  return (
    <div className="space-y-3 px-1 pt-1 pb-3 sm:pl-[1.125rem]">
      <div className="flex flex-wrap items-center gap-2">
        {!hold && <RunStatusBadge status={run.status} />}
        <span className="font-mono text-xs text-muted">
          {formatDateTime(run.startedAt)} · {duration(run.startedAt, run.finishedAt)}
        </span>
        {run.dedupeKey && <span className="font-mono text-xs text-muted">{t('key', { dedupeKey: run.dedupeKey })}</span>}
      </div>
      {hold && <RunnerHoldNotice automationId={run.automationId} hold={hold} />}
      {provenance && (
        <p className="text-small text-muted" data-testid="run-provenance">
          <span className="font-medium text-ink">{t('cause')}</span> {provenance.label}
          <span className={cn('block', provenance.trusted ? 'text-muted' : 'text-ink')}>{provenance.authority}</span>
        </p>
      )}
      {run.steps.length > 0 && (
        <ol className="divide-y divide-line rounded-lg border border-line-strong">
          {run.steps.map((s) => (
            <StepRow key={s.index} step={s} />
          ))}
        </ol>
      )}
      {run.output && 'message' in run.output && !guardedRunText(run) && <p className="text-sm text-muted">{String(run.output['message'])}</p>}
      <details className="text-xs">
        <summary className="cursor-pointer text-muted">{t('triggerData')}</summary>
        <pre className="mt-2 max-h-72 overflow-auto rounded-md border border-line bg-panel p-2 font-mono text-[11px] whitespace-pre-wrap">{JSON.stringify(run.triggerPayload, null, 2)}</pre>
      </details>
    </div>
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
        <span className="grid size-5 place-items-center rounded-xs bg-raised text-[11px] font-semibold text-muted tabular-nums">{step.index + 1}</span>
        <span className="flex-1 font-medium">{ACTION_LABEL[step.kind]}</span>
        <Badge tone={step.status === 'failed' ? 'danger' : step.status === 'succeeded' ? 'success' : 'neutral'}>{STEP_STATUS[step.status]}</Badge>
      </div>
      {step.error && (
        <p className="mt-1 flex items-start gap-1.5 text-xs text-ink">
          <XCircle className="mt-px size-3.5 shrink-0 text-danger" aria-hidden />
          <span className="min-w-0 break-words">{step.error}</span>
        </p>
      )}
      {task?.title && <p className="mt-1 text-xs text-muted">{t('task', { number: task.number ?? '', title: task.title })}</p>}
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
  const hold = run.runnerHold;
  if (run.status === 'waiting' && hold?.state === 'waiting') {
    const waits = t('runnerHold.waiting', { deadline: formatDateTime(hold.deadline) });
    return hold.coalesced ? `${waits} ${t('runnerHold.coalesced', { count: hold.coalesced })}` : waits;
  }
  if (run.status === 'blocked' && hold?.state === 'blocked') return t(`runnerHold.${hold.reason}`);
  const guarded = guardedRunText(run);
  if (guarded) return guarded;
  if (run.status === 'no_changes') return run.output && 'reason' in run.output && run.output['reason'] === 'duplicate' ? t('alreadyHandledBefore') : t('noChangesNothingWasPublished');
  const done = run.steps.filter((s) => s.status === 'succeeded').length;
  return t('actionsDone', { done, count: run.steps.length });
}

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
