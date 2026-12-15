import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, Ban, Lock, XCircle } from 'lucide-react';
import { roleAtLeast } from '@hive/contracts';
import { useBreadcrumbTail, useSession } from '@/shell';
import { Badge, Button, cn, ConfirmDialog, ListGroup, ListRow, PageHeader, toast } from '@/ui';
import { useCancelRun } from './api';
import { latestSteps } from './graph-utils';
import { formatDateTime, formatDuration, NODE_KIND_META, stepStatusMeta } from './meta';
import { PrivateRunChip, RunStatusBadge } from './RunsList';
import type { Catalog, RunDetail } from './types';
import { workflowsMessages } from './messages';
import { runMessages } from './run/run-messages';
import { runPayerFact } from './run/run-payer';

const { t } = workflowsMessages;

export function RestrictedRunView({ detail, catalog }: { detail: RunDetail; catalog: Catalog | undefined }) {
  const { run, graph } = detail;
  const { org, user } = useSession();
  const pays = runPayerFact(run, catalog, user.id);
  const admin = roleAtLeast(org.role, 'admin');
  const latest = useMemo(() => latestSteps(run.steps), [run.steps]);
  const cancel = useCancelRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const nodes = graph.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end');
  const task = run.context['task'] as { title?: string | null; number?: number | null } | undefined;
  useBreadcrumbTail(run.workflowName, runMessages.t('runNumber', { id: run.id.slice(0, 8) }));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        width="narrow"
        className="[&>div]:pb-2 sm:[&>div]:pb-2"
        back={
          <Link to="/workflows" search={{ tab: 'runs' } as never} aria-label={t('backToRuns')} title={t('backToRuns')}>
            <ArrowLeft />
          </Link>
        }
        title={run.workflowName}
        actions={
          admin &&
          active && (
            <Button size="sm" variant="outline" icon={<Ban className="size-4" />} onClick={() => setConfirmCancel(true)}>
              {t('cancel')}
            </Button>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto w-full max-w-3xl space-y-4 px-4 pb-4 sm:px-6 sm:pb-6">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
                <PrivateRunChip />
              </span>
              <span>{t('start', { dateTime: formatDateTime(run.startedAt) })}</span>
              <span>{t('duration', { duration: formatDuration(run.startedAt, run.finishedAt) })}</span>
              {pays && <span title={pays.title}>{runMessages.t('paysInline', { name: pays.text })}</span>}
              {task?.title && <span className="truncate">{t('taskRef', { task: `${task.number ? `#${task.number} ` : ''}${task.title}` })}</span>}
            </div>
            {run.error && (
              <p className="flex items-start gap-1.5 text-sm text-fg">
                <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                <span className="min-w-0 break-words">{run.error}</span>
              </p>
            )}
          </div>
          <div className="card-quiet flex items-start gap-3 p-3">
            <span className="card-quiet-icon" aria-hidden>
              <Lock />
            </span>
            <div className="min-w-0 space-y-1 text-sm">
              <p className="font-medium">{t('privateRunTitle')}</p>
              <p className="text-muted">{admin ? t('privateRunAdmin') : t('privateRunMember')}</p>
            </div>
          </div>
          <ListGroup label={t('privateRunSteps')}>
            {nodes.map((n) => {
              const step = latest[n.id];
              const meta = step ? stepStatusMeta(step.status) : null;
              const Kind = NODE_KIND_META[n.kind]?.icon;
              return (
                <ListRow
                  key={n.id}
                  leading={
                    <span className="relative grid size-8 place-items-center text-subtle">
                      {Kind && <Kind className="size-4" aria-hidden />}
                      <span className={cn('absolute right-1 bottom-1 size-2 rounded-full ring-2 ring-bg', meta ? meta.dot : 'bg-surface-3')} aria-hidden />
                    </span>
                  }
                  title={n.label || n.id}
                  meta={
                    meta ? (
                      <Badge tone={meta.tone} className="whitespace-nowrap">
                        {meta.label}
                      </Badge>
                    ) : (
                      <span className="text-subtle">{t('privateRunNotReached')}</span>
                    )
                  }
                />
              );
            })}
          </ListGroup>
        </div>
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
