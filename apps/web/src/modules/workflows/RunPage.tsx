import '@xyflow/react/dist/style.css';
import { useMemo, useState } from 'react';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { ReactFlowProvider } from '@xyflow/react';
import { Ban, Pencil, RotateCcw, XCircle } from 'lucide-react';
import { useBreadcrumbTail, useSession } from '@/shell';
import { Button, ConfirmDialog, EmptyState, FullPageSpinner, pillClass, toast } from '@/ui';
import { useCancelRun, useCatalog, useRetryRun, useRunDetail } from './api';
import { RunStatusBadge } from './RunsList';
import { RestrictedRunView } from './RunPrivate';
import type { Catalog, RunDetail } from './types';
import { workflowsMessages } from './messages';
import { RevisionLinks, withSettingsLinks } from './run/run-header';
import { RunBar, RunFacts } from './run/run-bar';
import { runMessages } from './run/run-messages';
import { useRunGraph } from './run/use-run-view';
import { RunGraph } from './run/RunGraph';
import { SidePanel } from './run/SidePanel';

export { LEGEND_STATUSES, Legend, RevisionLinks, withSettingsLinks } from './run/run-header';
export { READABLE_ZOOM } from './run/RunGraph';
export { ReviewBox } from './run/ReviewBox';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const search = useSearch({ strict: false }) as { gate?: string };
  const q = useRunDetail(runId);
  const catalog = useCatalog();
  useBreadcrumbTail(q.data?.run.workflowName);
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
  const { user } = useSession();
  const waitingForYou = useMemo(
    () =>
      new Set(
        detail.approvals
          .filter((a) => a.status === 'pending' && (detail.gateAccess?.[a.id]?.canDecide ?? (a.approverIds.includes(user.id) && !a.decisions.some((d) => d.userId === user.id))))
          .map((a) => a.nodeId),
      ),
    [detail.approvals, detail.gateAccess, user.id],
  );
  const { latest, computed, selected, setSelected, nodes, onNodesChange } = useRunGraph(detail, catalog, initialNode ?? [...waitingForYou][0], waitingForYou);
  const cancel = useCancelRun(run.id);
  const retry = useRetryRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const pending = detail.approvals.filter((a) => a.status === 'pending');
  const toReview = Object.values(latest).filter((st) => st.status === 'needs_review');
  const hasNotes = !!run.error || pending.length > 0 || toReview.length > 0 || !!run.revisionOf || !!run.revisions?.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RunBar
        detail={detail}
        status={<RunStatusBadge status={run.status} deviceHold={run.deviceHold} />}
        actions={
          <>
            {detail.workflow && (
              <Link
                to="/workflows/$workflowId"
                params={{ workflowId: detail.workflow.id }}
                aria-label={tr('editWorkflow')}
                className="inline-flex h-control-md items-center gap-1.5 rounded-sm px-2 text-small font-medium text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:outline-2 focus-visible:outline-honey"
              >
                <Pencil className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">{tr('editWorkflow')}</span>
              </Link>
            )}
            {active && (
              <Button variant="secondary" icon={<Ban className="size-3.5" />} onClick={() => setConfirmCancel(true)}>
                {tr('cancelRun')}
              </Button>
            )}
            {(run.status === 'failed' || run.status === 'cancelled') && (
              <Button
                variant="primary"
                icon={<RotateCcw className="size-3.5" />}
                loading={retry.isPending}
                onClick={() => void retry.mutateAsync({}).catch((err: Error) => toast.error(tr('couldNotRetry'), { description: err.message }))}
              >
                {tr('retry')}
              </Button>
            )}
          </>
        }
      />
      {hasNotes && (
        <div className="shrink-0 space-y-1.5 border-b border-line px-4 py-2 sm:px-5">
          {run.error && (
            <p className="flex items-start gap-1.5 text-sm text-ink">
              <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
              <span className="min-w-0 break-words">{withSettingsLinks(run.error)}</span>
            </p>
          )}
          {pending.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="text-small font-medium text-muted">{tr('waitingForADecision2')}</span>
              {pending.map((a) => (
                <button key={a.id} type="button" onClick={() => setSelected(a.nodeId)} className={pillClass(selected === a.nodeId)}>
                  {a.title}
                </button>
              ))}
            </div>
          )}
          {toReview.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-sm" role="status">
              <span className="text-small font-medium text-muted">{tr('reviewManually')}</span>
              {toReview.map((st) => (
                <button key={st.id} type="button" onClick={() => setSelected(st.nodeId)} className={pillClass(selected === st.nodeId)}>
                  {graph.nodes.find((n) => n.id === st.nodeId)?.label || st.nodeId}
                </button>
              ))}
            </div>
          )}
          <RevisionLinks run={run} graph={graph} />
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
        <section aria-label={rt('graph')} className="relative flex min-h-[360px] min-w-0 flex-1 flex-col">
          <div className="shrink-0 px-4 pt-3 lg:absolute lg:top-3.5 lg:left-4 lg:z-10 lg:p-0 lg:pr-4">
            <RunFacts detail={detail} catalog={catalog} />
          </div>
          <RunGraph nodes={nodes} edges={computed.edges} onNodesChange={onNodesChange} selected={selected} onSelect={setSelected} />
        </section>
        <aside aria-label={tr('stepDetails')} className="flex max-h-[60%] min-h-0 flex-col border-t border-line bg-panel lg:max-h-none lg:w-[380px] lg:shrink-0 lg:border-t-0 lg:border-l">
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
