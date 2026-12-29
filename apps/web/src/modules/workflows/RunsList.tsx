import type { Id } from '@hive/contracts';
import { History, Lock, Workflow } from 'lucide-react';
import { useSession } from '@/shell';
import { Badge, ListEmpty, ListGroup, ListRow, Spinner } from '@/ui';
import { useCatalog, useRuns, type RunsFilter } from './api';
import { provenanceView } from './gate-logic';
import { formatDateTime, formatDuration, relativeTime, RUN_STATUS_META, STEP_DEVICE_HOLD_META } from './meta';
import { runPayerFact } from './run/run-payer';
import type { Catalog, RunView } from './types';
import { workflowsListMessages } from './list.messages';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;
const { t: tl } = workflowsListMessages;

export function RunStatusBadge({ status, deviceHold }: { status: RunView['status']; deviceHold?: RunView['deviceHold'] }) {
  if (status === 'blocked' && deviceHold) {
    const hold = STEP_DEVICE_HOLD_META[deviceHold];
    const Icon = hold.icon;
    return (
      <Badge tone={hold.tone} className="whitespace-nowrap">
        <Icon className="size-3" aria-hidden />
        {hold.label}
      </Badge>
    );
  }
  const meta = RUN_STATUS_META[status];
  return (
    <Badge tone={meta.tone} className="whitespace-nowrap">
      {meta.label}
    </Badge>
  );
}

export function PrivateRunChip() {
  return (
    <Badge className="whitespace-nowrap" title={t('privateRunHint')}>
      <Lock className="size-3" aria-hidden />
      {t('privateRun')}
    </Badge>
  );
}

function stepProgress(run: RunView): string | null {
  if (!run.steps.length) return null;
  const latest = new Map<string, string>();
  for (const s of run.steps) latest.set(s.nodeId, s.status);
  const done = [...latest.values()].filter((s) => s === 'succeeded' || s === 'skipped').length;
  return `${done}/${latest.size}`;
}

export function RunsList({ filter, showWorkflow = true, emptyText }: { filter: RunsFilter; showWorkflow?: boolean; emptyText?: string }) {
  const runs = useRuns(filter);
  if (runs.isLoading) {
    return (
      <div className="grid place-items-center py-12">
        <Spinner />
      </div>
    );
  }
  if (!runs.data?.length) {
    return <ListEmpty icon={<History />}>{emptyText ?? t('runAWorkflowToSee')}</ListEmpty>;
  }
  return <RunRows runs={runs.data} showWorkflow={showWorkflow} />;
}

export function RunRows({ runs, showWorkflow = true }: { runs: readonly RunView[]; showWorkflow?: boolean }) {
  const catalog = useCatalog().data;
  return (
    <ListGroup aria-label={t('runs')}>
      {runs.map((run) => (
        <RunRow key={run.id} run={run} showWorkflow={showWorkflow} catalog={catalog} />
      ))}
    </ListGroup>
  );
}

export function runShortId(id: string): string {
  return `#${id.slice(0, 8)}`;
}

function taskTitle(run: RunView): string {
  const task = run.context['task'];
  return task && typeof task === 'object' && 'title' in task ? String(task.title ?? '') : '';
}

function limitText(run: RunView, catalog: Catalog | undefined, me: Id): string | null {
  const payer = runPayerFact(run, catalog, me);
  if (!payer) return null;
  if (!run.payer) return tl('usesNoLimit');
  return run.payer.userId === me ? tl('usesYourLimit') : tl('usesLimitOf', { name: payer.text });
}

function runSentence(run: RunView, catalog: Catalog | undefined, me: Id): string {
  const actor = catalog?.members.find((m) => m.id === run.provenance?.actorId)?.name ?? catalog?.agents.find((a) => a.id === run.provenance?.actorId)?.name;
  const progress = stepProgress(run);
  return [
    ...(progress ? [t('steps', { progress })] : []),
    ...(run.provenance ? [tl('startedByWho', { name: actor ?? provenanceView(run.provenance).label })] : []),
    limitText(run, catalog, me),
    t('duration', { duration: formatDuration(run.startedAt, run.finishedAt) }),
  ]
    .filter(Boolean)
    .join(' · ');
}

function RunRow({ run, showWorkflow, catalog }: { run: RunView; showWorkflow: boolean; catalog: Catalog | undefined }) {
  const { user } = useSession();
  const task = taskTitle(run);
  const when = relativeTime(run.startedAt);
  const sentence = runSentence(run, catalog, user.id);
  const name = task ? tl('runOf', { workflow: run.workflowName, task }) : run.workflowName;
  return (
    <ListRow
      to="/workflows/runs/$runId"
      params={{ runId: run.id }}
      label={showWorkflow ? `${name} ${runShortId(run.id)}` : `${when} · ${RUN_STATUS_META[run.status].label}`}
      leading={<Workflow aria-hidden />}
      title={showWorkflow ? name : task || when}
      description={<span title={`${runShortId(run.id)} · v${run.workflowVersion} · ${sentence}`}>{run.error ? <span className="text-danger">{run.error}</span> : sentence}</span>}
      meta={
        <>
          {run.provenance && !run.provenance.onBehalfOfOwner && <Badge tone="warning">{t('withoutOwnerPermissions')}</Badge>}
          {run.restricted && <PrivateRunChip />}
          <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
          {(showWorkflow || task) && <span title={formatDateTime(run.startedAt)}>{when}</span>}
        </>
      }
      metaBelowOnPhone
    />
  );
}
