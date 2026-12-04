import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Ban, Lock, XCircle } from 'lucide-react';
import { roleAtLeast } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Card, ConfirmDialog, toast } from '@/ui';
import { useCancelRun } from './api';
import { latestSteps } from './graph-utils';
import { formatDateTime, formatDuration, NODE_KIND_META, stepStatusMeta } from './meta';
import { PrivateRunChip, RunStatusBadge } from './RunsList';
import type { RunDetail } from './types';
import { workflowsMessages } from './messages';

const { t } = workflowsMessages;

/**
 * PLQ-608 (D66, PLQ-604 c1): a workflow run the viewer does not take part in: its existence, status
 * and the status of each step; no context, step results or artifacts. Admins also see the error and
 * may cancel an active run.
 */
export function RestrictedRunView({ detail }: { detail: RunDetail }) {
  const { run, graph } = detail;
  const { org } = useSession();
  const admin = roleAtLeast(org.role, 'admin');
  const latest = useMemo(() => latestSteps(run.steps), [run.steps]);
  const cancel = useCancelRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const nodes = graph.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end');
  const task = run.context['task'] as { title?: string | null; number?: number | null } | undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2.5 sm:px-4">
        <Link to="/workflows" search={{ tab: 'runs' } as never} className="grid size-10 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('backToRuns')}>
          <ArrowLeft className="size-4" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-base font-semibold">{run.workflowName}</h1>
            <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
            <PrivateRunChip />
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted">
            <span>{t('start', { dateTime: formatDateTime(run.startedAt) })}</span>
            <span>{t('duration', { duration: formatDuration(run.startedAt, run.finishedAt) })}</span>
            {task?.title && <span className="truncate">{t('taskRef', { task: `${task.number ? `#${task.number} ` : ''}${task.title}` })}</span>}
          </div>
        </div>
        {admin && active && (
          <Button size="sm" variant="outline" icon={<Ban className="size-4" />} onClick={() => setConfirmCancel(true)}>
            {t('cancel')}
          </Button>
        )}
      </div>
      <div className="mx-auto w-full max-w-3xl flex-1 space-y-4 overflow-auto p-4 sm:p-6">
        <Card className="flex items-start gap-3 p-4">
          <Lock className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0 space-y-1 text-sm">
            <p className="font-medium">{t('privateRunTitle')}</p>
            <p className="text-muted">{admin ? t('privateRunAdmin') : t('privateRunMember')}</p>
          </div>
        </Card>
        {run.error && (
          <Card className="flex items-start gap-2 p-4 text-sm text-danger">
            <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{run.error}</span>
          </Card>
        )}
        <Card className="p-0">
          <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">{t('privateRunSteps')}</h2>
          <ul className="divide-y divide-border">
            {nodes.map((n) => {
              const step = latest[n.id];
              const meta = step ? stepStatusMeta(step.status) : null;
              const Kind = NODE_KIND_META[n.kind]?.icon;
              return (
                <li key={n.id} className="flex min-h-12 items-center gap-3 px-4 py-2 text-sm">
                  {Kind && <Kind className="size-4 shrink-0 text-subtle" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{n.label || n.id}</span>
                  {meta ? (
                    <Badge tone={meta.tone} className="whitespace-nowrap">
                      {meta.label}
                    </Badge>
                  ) : (
                    <span className="text-xs text-subtle">{t('privateRunNotReached')}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title={t('cancelTheRun')}
        description={t('runningAgentsWillBeStopped')}
        confirmLabel={t('cancelRun')}
        danger
        loading={cancel.isPending}
        onConfirm={() =>
          void cancel.mutateAsync({}).then(
            () => setConfirmCancel(false),
            (err: Error) => toast.error(t('couldNotCancel'), { description: err.message }),
          )
        }
      />
    </div>
  );
}
