import '@xyflow/react/dist/style.css';
import { useState } from 'react';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { ReactFlowProvider } from '@xyflow/react';
import { ArrowLeft, Ban, Pencil, RotateCcw, SearchCheck, ShieldCheck, XCircle } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, pillClass, toast } from '@/ui';
import { useCancelRun, useCatalog, useRetryRun, useRunDetail } from './api';
import { LongFlowChip } from './LongFlowSettings';
import { formatDateTime, formatDuration } from './meta';
import { RunStatusBadge } from './RunsList';
import { RestrictedRunView } from './RunPrivate';
import type { Catalog, RunDetail } from './types';
import { workflowsMessages } from './messages';
import { ProvenanceInline, RevisionLinks, RunHeader, withSettingsLinks } from './run/run-header';
import { useRunGraph } from './run/use-run-view';
import { RunGraph } from './run/RunGraph';
import { SidePanel } from './run/SidePanel';

export { LEGEND_STATUSES, Legend, ProvenanceInline, RevisionLinks, RunHeader, withSettingsLinks } from './run/run-header';
export { READABLE_ZOOM } from './run/RunGraph';
export { ReviewBox } from './run/ReviewBox';

const { t: tr } = workflowsMessages;

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const search = useSearch({ strict: false }) as { gate?: string };
  const q = useRunDetail(runId);
  const catalog = useCatalog();
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        title={tr('runNotFound')}
        description={(q.error as Error | null)?.message}
        action={
          <Link to="/workflows" search={{ tab: 'runs' } as never} className="text-sm underline">
            {tr('backToRuns')}
          </Link>
        }
      />
    );
  }
  if (q.data.restricted) return <RestrictedRunView detail={q.data} />;
  return (
    <ReactFlowProvider>
      <RunView detail={q.data} catalog={catalog.data} initialNode={search.gate} />
    </ReactFlowProvider>
  );
}

function RunView({ detail, catalog, initialNode }: { detail: RunDetail; catalog: Catalog | undefined; initialNode?: string | undefined }) {
  const { run, graph } = detail;
  const { latest, computed, selected, setSelected, nodes, onNodesChange } = useRunGraph(detail, catalog, initialNode);
  const cancel = useCancelRun(run.id);
  const retry = useRetryRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const task = run.context['task'] as { title?: string; number?: number } | undefined;
  const pending = detail.approvals.filter((a) => a.status === 'pending');
  const toReview = Object.values(latest).filter((st) => st.status === 'needs_review');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RunHeader
        back={
          <Link to="/workflows" search={{ tab: 'runs' } as never} aria-label={tr('backToRuns')} title={tr('backToRuns')}>
            <ArrowLeft />
          </Link>
        }
        title={run.workflowName}
        actions={
          <>
            {detail.workflow && (
              <Link
                to="/workflows/$workflowId"
                params={{ workflowId: detail.workflow.id }}
                className="inline-flex h-control-md items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
              >
                <Pencil className="size-3.5" />
                <span className="hidden sm:inline">{tr('editWorkflow')}</span>
              </Link>
            )}
            {active && (
              <Button size="sm" variant="outline" icon={<Ban className="size-4" />} onClick={() => setConfirmCancel(true)}>
                {tr('cancel')}
              </Button>
            )}
            {(run.status === 'failed' || run.status === 'cancelled') && (
              <Button
                size="sm"
                variant="primary"
                icon={<RotateCcw className="size-4" />}
                loading={retry.isPending}
                onClick={() => void retry.mutateAsync({}).catch((err: Error) => toast.error(tr('couldNotRetry'), { description: err.message }))}
              >
                {tr('retry')}
              </Button>
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <RunStatusBadge status={run.status} deviceHold={run.deviceHold} />
            <Badge>v{run.workflowVersion}</Badge>
            {run.longFlow && <LongFlowChip />}
          </span>
          <span>{tr('start', { dateTime: formatDateTime(run.startedAt) })}</span>
          <span>{tr('duration', { duration: formatDuration(run.startedAt, run.finishedAt) })}</span>
          <ProvenanceInline run={run} catalog={catalog} />
          {task?.title && <span className="truncate">{tr('taskRef', { task: `${task.number ? `#${task.number} ` : ''}${task.title}` })}</span>}
        </div>
        <RevisionLinks run={run} graph={graph} />
        {run.error && (
          <p className="flex items-start gap-1.5 text-sm text-fg">
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <span className="min-w-0 break-words">{withSettingsLinks(run.error)}</span>
          </p>
        )}
        {pending.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <ShieldCheck className="size-4 text-waiting-ink" aria-hidden />
              {tr('waitingForADecision2')}
            </span>
            {pending.map((a) => (
              <button key={a.id} type="button" onClick={() => setSelected(a.nodeId)} className={pillClass(selected === a.nodeId)}>
                {a.title}
              </button>
            ))}
          </div>
        )}
        {toReview.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm" role="status">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <SearchCheck className="size-4 text-(--wf-review)" aria-hidden />
              {tr('reviewManually')}
            </span>
            {toReview.map((st) => (
              <button key={st.id} type="button" onClick={() => setSelected(st.nodeId)} className={pillClass(selected === st.nodeId)}>
                {graph.nodes.find((n) => n.id === st.nodeId)?.label || st.nodeId}
              </button>
            ))}
          </div>
        )}
      </RunHeader>

      <div className="relative flex min-h-0 flex-1 flex-col border-t border-border-faint lg:flex-row">
        <RunGraph nodes={nodes} edges={computed.edges} onNodesChange={onNodesChange} selected={selected} onSelect={setSelected} />
        <aside aria-label={tr('stepDetails')} className="flex max-h-[55%] min-h-0 flex-col border-t border-border-faint lg:max-h-none lg:w-[26rem] lg:border-t-0 lg:border-l">
          <SidePanel detail={detail} nodeId={selected} catalog={catalog} />
        </aside>
      </div>
      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title={tr('cancelTheRun')}
        description={tr('runningAgentsWillBeStopped')}
        confirmLabel={tr('cancelRun')}
        danger
        loading={cancel.isPending}
        onConfirm={() =>
          void cancel.mutateAsync({}).then(
            () => setConfirmCancel(false),
            (err: Error) => toast.error(tr('couldNotCancel'), { description: err.message }),
          )
        }
      />
    </div>
  );
}
