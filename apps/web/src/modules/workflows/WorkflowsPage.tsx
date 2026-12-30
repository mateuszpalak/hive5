import { lazy, Suspense, useState } from 'react';
import { Link, useSearch } from '@tanstack/react-router';
import { ArrowRight, ChartNoAxesColumn, CircleDashed, History, ListChecks, Plus, ShieldCheck, Split, Workflow } from 'lucide-react';
import { useProjectScope, useSession } from '@/shell';
import { Button, cn, EmptyState, ListEmpty, ListGroup, ListSection, ListTile, NavTabs, PageHeader, SectionToolbar, Select, Spinner } from '@/ui';
import { useCatalog, usePendingApprovals, useRuns, useWorkflows, type RunsFilter } from './api';
import { DescribeWorkflowButton } from './DescribeWorkflowDialog';
import { gateSummary } from './gate-decision';
import { GateHelp } from './GateDecision';
import { relativeTime } from './meta';
import { NewWorkflowDialog } from './NewWorkflowDialog';
import { RunRows, RunsList, runShortId } from './RunsList';
import { StartRunDialog } from './StartRunDialog';
import { WorkflowRow } from './WorkflowRow';
import type { PendingApproval, WorkflowListItem } from './types';
import { workflowsListMessages } from './list.messages';
import { workflowsMessages } from './messages';
import { resultsMessages } from './results.messages';
import { streamsMessages } from './streams/messages';

const { t: tr } = workflowsMessages;
const { t: tl } = workflowsListMessages;

const ResultsTab = lazy(() => import('./ResultsTab').then((m) => ({ default: m.ResultsTab })));

const StreamsTab = lazy(() => import('./streams/StreamsTab').then((m) => ({ default: m.StreamsTab })));

const TABS = ['workflows', 'runs', 'streams', 'approvals', 'results'] as const;
type Tab = (typeof TABS)[number];

const tabOf = (value: unknown): Tab | undefined => TABS.find((tab) => tab === value);

export function validateWorkflowsSearch(search: Record<string, unknown>): { tab?: Tab; status?: string } {
  const tab = tabOf(search['tab']);
  const status = search['status'];
  return {
    ...(tab ? { tab } : {}),
    ...(typeof status === 'string' ? { status } : {}),
  };
}

export function ApprovalCard({ approval, memberName, viewerId }: { approval: PendingApproval; memberName: (id: string) => string; viewerId?: string }) {
  const { progress, waiting } = gateSummary(approval, memberName, viewerId);
  const satisfied = approval.card?.satisfied === true;
  const missing = approval.card ? approval.card.requirements.filter((r) => r.state !== 'met' && r.id !== 'approvers') : [];
  return (
    <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start" data-testid="approval-card">
      <ListTile aria-hidden className="max-sm:hidden">
        <ShieldCheck />
      </ListTile>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div>
          <div className="text-sm font-medium">{approval.title}</div>
          <div className="text-small text-muted">
            {approval.workflowName} <span className="font-mono text-subtle">{runShortId(approval.runId)}</span> · {relativeTime(approval.createdAt)}
          </div>
        </div>
        {(progress || waiting) && (
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
            {progress && <span className={cn('font-medium', satisfied ? 'text-done' : 'text-ink')}>{progress}</span>}
            {progress && waiting && (
              <span className="text-subtle" aria-hidden>
                ·
              </span>
            )}
            {waiting && <span className="text-muted">{waiting}</span>}
          </p>
        )}
        {missing.length > 0 && (
          <ul className="space-y-1 text-sm text-muted">
            {missing.slice(0, 3).map((r) => (
              <li key={r.id} className="flex items-start gap-1.5">
                <CircleDashed className={cn('mt-0.5 size-3.5 shrink-0', r.state === 'failed' ? 'text-danger' : 'text-muted')} aria-hidden />
                <span className="min-w-0">{r.kind === 'criteria' ? tr('criterion', { label: r.label }) : r.label}</span>
              </li>
            ))}
            {missing.length > 3 && <li className="pl-5 text-xs text-subtle">{tr('moreOnCard', { count: missing.length - 3 })}</li>}
          </ul>
        )}
        {!approval.card && approval.criteria && <p className="line-clamp-3 whitespace-pre-wrap text-sm text-muted">{approval.criteria}</p>}
      </div>
      <Link
        to="/workflows/runs/$runId"
        params={{ runId: approval.runId }}
        search={{ gate: approval.nodeId } as never}
        className="btn-primary inline-flex h-control-md shrink-0 items-center justify-center gap-1.5 self-start rounded-lg px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-sm:self-stretch"
      >
        {tr('openAndDecide')}
        <ArrowRight className="size-3.5" aria-hidden />
      </Link>
    </li>
  );
}

function Loading() {
  return (
    <div className="grid place-items-center py-16">
      <Spinner />
    </div>
  );
}

function PageActions({ onNew }: { onNew: () => void }) {
  return (
    <Button variant="primary" icon={<Plus className="size-4" />} onClick={onNew}>
      <span className="hidden sm:inline">{tr('newWorkflow')}</span>
      <span className="sm:hidden">{tr('new')}</span>
    </Button>
  );
}

function DefinitionsTab({ query, scope, onNew, onRun }: { query: string; scope: ReturnType<typeof useProjectScope>; onNew: () => void; onRun: (w: WorkflowListItem) => void }) {
  const workflows = useWorkflows();
  const approvals = usePendingApprovals().data;
  if (workflows.isLoading) return <Loading />;
  if (!workflows.data?.length) {
    return (
      <EmptyState
        icon={<Workflow />}
        title={tr('noWorkflows')}
        description={tr('createAProcessWithAgents')}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <DescribeWorkflowButton variant="outline" />
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={onNew}>
              {tr('newWorkflow')}
            </Button>
          </div>
        }
      />
    );
  }
  const filtered = workflows.data.filter((w) => scope.matches(w.projectId, { withUnscoped: true })).filter((w) => !query || `${w.name} ${w.description}`.toLowerCase().includes(query.toLowerCase()));
  if (!filtered.length) return <ListEmpty>{query ? tr('noWorkflowsMatch', { query }) : tr('noWorkflowsInScope')}</ListEmpty>;
  return (
    <div className="space-y-8">
      {!query && <RunningNow projectId={scope.query} />}
      <ListSection title={tl('yourWorkflows')}>
        <ListGroup aria-label={tr('definitions')}>
          {filtered.map((w) => (
            <WorkflowRow key={w.id} workflow={w} waiting={approvals?.filter((a) => a.workflowId === w.id).length} onRun={() => onRun(w)} />
          ))}
        </ListGroup>
      </ListSection>
    </div>
  );
}

const RUNNING_SHOWN = 5;

export function RunningNow({ projectId }: { projectId: RunsFilter['projectId'] }) {
  const runs = useRuns({ status: 'active', ...(projectId ? { projectId } : {}) }).data;
  if (!runs?.length) return null;
  return (
    <ListSection
      title={
        <>
          {tl('runningNow')} <span className="font-normal text-muted tabular-nums">{runs.length}</span>
        </>
      }
      actions={
        <Link to="/workflows" search={{ tab: 'runs' } as never} className="text-small text-link hover:underline">
          {tl('allRuns')}
        </Link>
      }
    >
      <RunRows runs={runs.slice(0, RUNNING_SHOWN)} />
    </ListSection>
  );
}

function ApprovalsTab() {
  const { user } = useSession();
  const approvals = usePendingApprovals();
  const catalog = useCatalog();
  const memberName = (id: string) => catalog.data?.members.find((m) => m.id === id)?.name ?? tr('user');
  if (approvals.isLoading) return <Loading />;
  if (!approvals.data?.length) return <ListEmpty icon={<ShieldCheck />}>{tr('everyGatePassedWhenA')}</ListEmpty>;
  return (
    <div className="space-y-4">
      <GateHelp />
      <ListGroup aria-label={tr('toApprove')}>
        {approvals.data.map((a) => (
          <ApprovalCard key={a.id} approval={a} memberName={memberName} viewerId={user.id} />
        ))}
      </ListGroup>
    </div>
  );
}

function RunsFilters({ status, onStatus }: { status: string; onStatus: (s: string) => void }) {
  return (
    <>
      <Select aria-label={tr('filterStatus')} data-filter-active={!!status || undefined} className="w-auto" value={status} onChange={(e) => onStatus(e.target.value)}>
        <option value="">{tr('allStatuses')}</option>
        <option value="active">{tr('active')}</option>
        <option value="blocked">{tr('waitingForADecision3')}</option>
        <option value="succeeded">{tr('finished')}</option>
        <option value="failed">{tr('error')}</option>
        <option value="cancelled">{tr('cancelled')}</option>
      </Select>
    </>
  );
}

export function WorkflowsPage() {
  const search = useSearch({ strict: false }) as { tab?: Tab; status?: string };
  const tab = tabOf(search.tab) ?? 'workflows';
  const workflows = useWorkflows();
  const approvals = usePendingApprovals();
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState<WorkflowListItem | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(search.status ?? '');
  const scope = useProjectScope();
  const actions = <PageActions onNew={() => setCreating(true)} />;

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={tr('nav')} description={tr('processesWithAgentsAndApproval')} actions={<div className="flex items-center gap-2">{actions}</div>} />
      <NavTabs<Tab>
        label={tr('nav')}
        className="md:hidden"
        value={tab}
        items={[
          { id: 'workflows', label: tr('definitions'), icon: <Workflow />, to: '/workflows' },
          { id: 'runs', label: tr('runs'), icon: <History />, to: '/workflows', search: { tab: 'runs' } },
          { id: 'streams', label: streamsMessages.t('tab'), icon: <Split />, to: '/workflows', search: { tab: 'streams' } },
          { id: 'approvals', label: tr('toApprove'), icon: <ListChecks />, to: '/workflows', search: { tab: 'approvals' }, count: approvals.data?.length ?? 0 },
          { id: 'results', label: resultsMessages.t('tab'), icon: <ChartNoAxesColumn />, to: '/workflows', search: { tab: 'results' } },
        ]}
      />
      {tab === 'workflows' && (workflows.isLoading || !!workflows.data?.length) && (
        <SectionToolbar search={{ value: query, onChange: setQuery, placeholder: tr('searchWorkflows'), label: tr('searchWorkflows2') }} />
      )}
      {tab === 'runs' && <SectionToolbar filters={<RunsFilters status={status} onStatus={setStatus} />} />}
      {tab === 'results' || tab === 'streams' ? (
        <Suspense fallback={<Loading />}>{tab === 'results' ? <ResultsTab projectId={scope.query} /> : <StreamsTab />}</Suspense>
      ) : (
        <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-1 pb-6 sm:px-6">
          {tab === 'workflows' && <DefinitionsTab query={query} scope={scope} onNew={() => setCreating(true)} onRun={setRunning} />}
          {tab === 'runs' && <RunsList filter={{ ...(status ? { status } : {}), ...(scope.query ? { projectId: scope.query } : {}) }} />}
          {tab === 'approvals' && <ApprovalsTab />}
        </div>
      )}
      <NewWorkflowDialog open={creating} onClose={() => setCreating(false)} />
      {running && <StartRunDialog open onClose={() => setRunning(null)} workflow={running} />}
    </div>
  );
}
