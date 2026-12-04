import { Link } from '@tanstack/react-router';
import { ChevronRight, History, Lock } from 'lucide-react';
import { Badge, EmptyState, Spinner } from '@/ui';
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
    return <EmptyState icon={<History />} title={t('noRuns')} description={emptyText ?? t('runAWorkflowToSee')} />;
  }
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
      {runs.data.map((run) => {
        const progress = stepProgress(run);
        return (
          <li key={run.id}>
            <Link
              to="/workflows/runs/$runId"
              params={{ runId: run.id }}
              className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {showWorkflow && <span className="truncate font-medium">{run.workflowName}</span>}
                  <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
                  {run.restricted && <PrivateRunChip />}
                  {typeof run.context['task'] === 'object' && run.context['task'] && (
                    <span className="truncate text-sm text-muted">· {String((run.context['task'] as Record<string, unknown>)['title'] ?? '')}</span>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-subtle">
                  <span title={formatDateTime(run.startedAt)}>{relativeTime(run.startedAt)}</span>
                  <span>{t('duration', { duration: formatDuration(run.startedAt, run.finishedAt) })}</span>
                  <span>v{run.workflowVersion}</span>
                  {progress && <span>{t('steps', { progress })}</span>}
                  {run.provenance && (
                    <span>
                      {t('cause', { cause: provenanceView(run.provenance).label })}
                      {run.provenance.onBehalfOfOwner ? '' : t('withoutOwnerPermissions2')}
                    </span>
                  )}
                </div>
                {run.error && <div className="mt-1 truncate text-xs text-danger">{run.error}</div>}
              </div>
              <ChevronRight className="size-4 shrink-0 text-subtle" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
