import { Link } from '@tanstack/react-router';
import { ChevronRight, History, Lock, Workflow } from 'lucide-react';
import { Badge, ListEmpty, Spinner } from '@/ui';
import { useRuns, type RunsFilter } from './api';
import { provenanceView } from './gate-logic';
import { formatDateTime, formatDuration, relativeTime, RUN_STATUS_META, STEP_DEVICE_HOLD_META } from './meta';
import type { RunView } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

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
  return (
    <ul role="list" aria-label={t('runs')} className="border-t border-line">
      {runs.data.map((run) => (
        <RunRow key={run.id} run={run} showWorkflow={showWorkflow} />
      ))}
    </ul>
  );
}

export function runShortId(id: string): string {
  return `#${id.slice(0, 8)}`;
}

function RunRow({ run, showWorkflow }: { run: RunView; showWorkflow: boolean }) {
  const progress = stepProgress(run);
  const task = typeof run.context['task'] === 'object' && run.context['task'] ? String((run.context['task'] as Record<string, unknown>)['title'] ?? '') : '';
  const details = [
    t('duration', { duration: formatDuration(run.startedAt, run.finishedAt) }),
    `v${run.workflowVersion}`,
    ...(progress ? [t('steps', { progress })] : []),
    ...(run.provenance ? [t('cause', { cause: provenanceView(run.provenance).label }) + (run.provenance.onBehalfOfOwner ? '' : t('withoutOwnerPermissions2'))] : []),
  ];
  const when = relativeTime(run.startedAt);
  return (
    <li data-list-row className="group/row relative flex min-h-[60px] items-center gap-3.5 rounded-sm border-b border-line px-2 py-2 transition-colors hover:bg-selected motion-reduce:transition-none">
      <span aria-hidden className="grid size-[30px] shrink-0 place-items-center rounded-md bg-raised text-muted max-sm:hidden">
        <Workflow className="size-[15px]" />
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/workflows/runs/$runId"
            params={{ runId: run.id }}
            aria-label={showWorkflow ? `${run.workflowName} ${runShortId(run.id)}` : `${when} · ${RUN_STATUS_META[run.status].label}`}
            className='min-w-0 truncate text-sm font-medium text-ink outline-none after:absolute after:inset-0 after:rounded-[inherit] after:content-[""] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset'
          >
            {showWorkflow ? run.workflowName : <span title={formatDateTime(run.startedAt)}>{when}</span>}
          </Link>
          <span className="shrink-0 font-mono text-xs text-subtle">{runShortId(run.id)}</span>
          <span className="relative z-1 flex shrink-0 items-center gap-1.5">
            <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
            {run.restricted && <PrivateRunChip />}
          </span>
        </span>
        <span className="mt-1 block truncate text-small text-muted">
          {task && <>{task} · </>}
          {details.join(' · ')}
        </span>
        {run.error && <span className="mt-0.5 block truncate text-small text-danger">{run.error}</span>}
      </span>
      {showWorkflow && (
        <span className="shrink-0 font-mono text-xs text-muted max-sm:hidden" title={formatDateTime(run.startedAt)}>
          {when}
        </span>
      )}
      <ChevronRight className="size-4 shrink-0 text-subtle" aria-hidden />
    </li>
  );
}
