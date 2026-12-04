import { ChevronRight, History, Lock } from 'lucide-react';
import { Badge, ListEmpty, ListGroup, ListRow, Spinner } from '@/ui';
import { useRuns, type RunsFilter } from './api';
import { provenanceView } from './gate-logic';
import { formatDateTime, formatDuration, relativeTime, RUN_STATUS_META, STEP_DEVICE_HOLD_META } from './meta';
import type { RunView } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

/**
 * PLQ-578 (D60, D15): a blocked run whose only open steps wait for, or have no, device of the author
 * (`deviceHold`) is not waiting for a person: the step's device look (laptop / caution), never amber.
 */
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
      {(status === 'running' || status === 'blocked') && <span className={`size-1.5 rounded-full ${status === 'running' ? 'bg-status-working' : 'bg-status-blocked'} animate-pulse`} />}
      {meta.label}
    </Badge>
  );
}

/** PLQ-608 (D66): the "Private" chip of a run the viewer does not take part in. */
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
  // a grouped list (D69): the whole row opens the run; the status chip sits after the name
  return (
    <ListGroup aria-label={t('runs')}>
      {runs.data.map((run) => {
        const progress = stepProgress(run);
        const task = typeof run.context['task'] === 'object' && run.context['task'] ? String((run.context['task'] as Record<string, unknown>)['title'] ?? '') : '';
        const details = [
          t('duration', { duration: formatDuration(run.startedAt, run.finishedAt) }),
          `v${run.workflowVersion}`,
          ...(progress ? [t('steps', { progress })] : []),
          ...(run.provenance ? [t('cause', { cause: provenanceView(run.provenance).label }) + (run.provenance.onBehalfOfOwner ? '' : t('withoutOwnerPermissions2'))] : []),
        ];
        return (
          <ListRow
            key={run.id}
            to="/workflows/runs/$runId"
            params={{ runId: run.id }}
            title={showWorkflow ? run.workflowName : <span title={formatDateTime(run.startedAt)}>{relativeTime(run.startedAt)}</span>}
            {...(showWorkflow ? {} : { label: `${relativeTime(run.startedAt)} · ${RUN_STATUS_META[run.status].label}` })}
            titleExtra={
              <>
                <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
                {run.restricted && <PrivateRunChip />}
              </>
            }
            description={
              <>
                {task && <>{task} · </>}
                {details.join(' · ')}
                {run.error && <span className="block truncate text-danger">{run.error}</span>}
              </>
            }
            meta={
              <>
                {showWorkflow && (
                  <span className="max-sm:hidden" title={formatDateTime(run.startedAt)}>
                    {relativeTime(run.startedAt)}
                  </span>
                )}
                <ChevronRight className="size-4 text-subtle" aria-hidden />
              </>
            }
          />
        );
      })}
    </ListGroup>
  );
}
