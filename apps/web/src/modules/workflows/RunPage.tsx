import '@xyflow/react/dist/style.css';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Ban, MoreHorizontal, Pencil, RotateCcw } from 'lucide-react';
import { ModuleSlot, useSession } from '@/shell';
import { Button, cn, ConfirmDialog, EmptyState, FullPageSpinner, Menu, Tabs, toast, type MenuItem } from '@/ui';
import { useCancelRun, useCatalog, useRetryRun, useRunDetail } from './api';
import { RunStatusBadge } from './RunsList';
import { RestrictedRunView } from './RunPrivate';
import type { Catalog, RunDetail } from './types';
import { workflowsMessages } from './messages';
import { attentionItems } from './run/run-attention';
import { RunBar, RunFacts } from './run/run-bar';
import { RevisionLinks } from './run/run-header';
import { runPageMessages } from './run/run-page.messages';
import { RunDiagram } from './run/RunDiagram';
import { RunOverview } from './run/RunOverview';
import { StepError } from './run/StepDetails';
import { useRunCelebrations } from './run/use-run-view';
import { optionalErrorMessage } from '@hive/contracts';

export { RevisionLinks, withSettingsLinks } from './run/run-header';
export { READABLE_ZOOM } from './graph-view';
export { ReviewBox } from './run/ReviewBox';

const { t: tr } = workflowsMessages;
const { t } = runPageMessages;

export function RunPage() {
  const { runId } = useParams({ strict: false }) as { runId: string };
  const search = useSearch({ strict: false }) as { gate?: string; view?: 'diagram' };
  const q = useRunDetail(runId);
  const catalog = useCatalog();
  if (q.isLoading) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        title={tr('runNotFound')}
        description={optionalErrorMessage(q.error)}
        action={
          <Link to="/workflows" search={{ tab: 'runs' } as never} className="text-sm underline">
            {tr('backToRuns')}
          </Link>
        }
      />
    );
  }
  if (q.data.restricted) return <RestrictedRunView detail={q.data} catalog={catalog.data} />;
  return (
    <RunView
      key={`${runId}:${search.gate ?? ''}`}
      detail={q.data}
      catalog={catalog.data}
      linkedNode={q.data.graph.nodes.some((n) => n.id === search.gate) ? search.gate : undefined}
      view={search.view ?? 'overview'}
    />
  );
}

type RunPageView = 'overview' | 'diagram';

function RunView({ detail, catalog, linkedNode, view }: { detail: RunDetail; catalog: Catalog | undefined; linkedNode: string | undefined; view: RunPageView }) {
  const { run, graph } = detail;
  const { user, hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const items = useMemo(() => attentionItems(detail, { userId: user.id, isAdmin }), [detail, user.id, isAdmin]);
  const waitingForYou = useMemo(() => new Set(items.filter((i) => i.kind === 'gate' && i.mine).map((i) => i.node.id)), [items]);
  useRunCelebrations(detail);
  const navigate = useNavigate();
  const cancel = useCancelRun(run.id);
  const retry = useRetryRun(run.id);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const active = run.status === 'running' || run.status === 'blocked' || run.status === 'pending';
  const waiting = run.status === 'blocked';
  const workflowId = detail.workflow?.id;
  const menu: MenuItem[] = [
    ...(workflowId ? [{ label: tr('editWorkflow'), icon: <Pencil />, onSelect: () => void navigate({ to: '/workflows/$workflowId', params: { workflowId } }) }] : []),
    ...(waiting ? [{ label: tr('cancelRun'), icon: <Ban />, danger: true, onSelect: () => setConfirmCancel(true) }] : []),
  ];
  const showView = (next: RunPageView) =>
    void navigate({
      to: '/workflows/runs/$runId',
      params: { runId: run.id },
      search: { ...(linkedNode ? { gate: linkedNode } : {}), ...(next === 'diagram' ? { view: next } : {}) },
      replace: true,
      state: (previous) => previous,
      viewTransition: false,
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RunBar
        detail={detail}
        status={<RunStatusBadge status={run.status} deviceHold={run.deviceHold} />}
        actions={
          <>
            {active && !waiting && (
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
            {menu.length > 0 && (
              <Menu
                align="end"
                trigger={(p) => (
                  <Button {...p} variant="ghost" size="icon" aria-label={tr('moreActions')}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                )}
                items={menu}
              />
            )}
          </>
        }
      />
      <ModuleSlot name="run.panel" props={{ workflowRunId: run.id, className: 'px-4 sm:px-6' }} />
      <div className="shrink-0 border-b border-line">
        <div className={cn('mx-auto w-full px-4 pt-2.5 sm:px-6', view === 'overview' && 'max-w-4xl')}>
          <RunFacts detail={detail} catalog={catalog} />
          <RevisionLinks run={run} graph={graph} />
          {view === 'diagram' && run.error && (
            <div className="mt-1.5">
              <StepError error={run.error} />
            </div>
          )}
          <nav aria-label={t('views')}>
            <Tabs<RunPageView>
              className="-mx-3 mt-1 border-b-0"
              value={view}
              onChange={showView}
              items={[
                { id: 'overview', label: t('overview') },
                { id: 'diagram', label: t('diagram') },
              ]}
            />
          </nav>
        </div>
      </div>
      {view === 'overview' ? (
        <RunOverview detail={detail} catalog={catalog} items={items} waitingForYou={waitingForYou} linkedNode={linkedNode} />
      ) : (
        <RunDiagram detail={detail} catalog={catalog} initialNode={linkedNode ?? items[0]?.node.id ?? null} waitingForYou={waitingForYou} />
      )}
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
