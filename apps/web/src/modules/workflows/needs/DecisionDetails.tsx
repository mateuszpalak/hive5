import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import type { DashboardDecisionKind, Id } from '@hive/contracts';
import { ModuleSlot, useSession, type DecisionDetailsSlotProps } from '@/shell';
import { Disclosure, ErrorState, Markdown, Skeleton } from '@/ui';
import { useCatalog, useRunDetail } from '../api';
import { EvidencePackView } from '../evidence/EvidencePack';
import { AgentOpinions, GateRulesCard } from '../GateRulesCard';
import { latestSteps } from '../graph-utils';
import { workflowsMessages } from '../messages';
import { runMessages } from '../run/run-messages';
import { runPayerFact, stepPayerFact } from '../run/run-payer';
import type { Approval, Artifact, Catalog, RunDetail } from '../types';
import { decisionDetailsMessages } from './messages';

const { t } = decisionDetailsMessages;
const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

const ASKED_BY_KIND = {
  workflow_gate: 'asked.gate',
  workflow_review: 'asked.review',
  workflow_blocked: 'asked.blocked',
  human_task: 'asked.human_task',
  flow_budget: 'asked.budget',
} as const satisfies Partial<Record<DashboardDecisionKind, string>>;

type WorkflowKind = keyof typeof ASKED_BY_KIND;

const isWorkflowKind = (kind: DashboardDecisionKind): kind is WorkflowKind => kind in ASKED_BY_KIND;

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Facts({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string | undefined; catalog: Catalog | undefined }) {
  const { user } = useSession();
  const node = detail.graph.nodes.find((n) => n.id === nodeId);
  const pays = (node && stepPayerFact(detail.run, node, catalog, user.id)) ?? runPayerFact(detail.run, catalog, user.id);
  const task = detail.run.context['task'];
  const taskTitle = typeof task === 'object' && task !== null && 'title' in task && typeof task.title === 'string' ? task.title : null;
  const facts = [
    ...(taskTitle ? [{ label: rt('task'), value: taskTitle }] : []),
    { label: t('workflow'), value: detail.run.workflowName },
    ...(node ? [{ label: t('step'), value: node.label || node.id }] : []),
    ...(pays ? [{ label: rt('pays'), value: pays.text, title: pays.title }] : []),
  ];
  return (
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {facts.map((f) => (
        <div key={f.label} className="flex min-w-0 gap-1.5" title={'title' in f ? f.title : undefined}>
          <dt className="shrink-0 text-muted">{f.label}</dt>
          <dd className="min-w-0 truncate text-ink">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function GateQuestion({ approval, memberName }: { approval: Approval; memberName: (id: Id) => string }) {
  const checklist = approval.checklist ?? [];
  return (
    <>
      {approval.criteria && checklist.length === 0 && <p className="text-sm break-words whitespace-pre-wrap">{approval.criteria}</p>}
      {approval.card && <GateRulesCard card={approval.card} status={approval.status} checklist={checklist} />}
      <AgentOpinions opinions={approval.agentOpinions ?? []} memberName={memberName} />
    </>
  );
}

function Documents({ artifacts }: { artifacts: Artifact[] }) {
  if (artifacts.length === 0) return null;
  return (
    <Part title={t('documents')}>
      {artifacts.map((a) =>
        a.body ? (
          <Disclosure key={a.id} title={a.title || a.name}>
            <Markdown>{a.body}</Markdown>
          </Disclosure>
        ) : a.docId ? (
          <Link key={a.id} to="/knowledge/doc/$docId" params={{ docId: a.docId }} className="block w-fit text-sm text-link hover:underline">
            {a.title || a.name}
          </Link>
        ) : (
          <p key={a.id} className="text-sm text-muted">
            {a.title || a.name}
          </p>
        ),
      )}
    </Part>
  );
}

function agentRunsNewestFirst(detail: RunDetail): Id[] {
  const ids = detail.run.steps
    .toSorted((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .flatMap((s) => {
      const id = s.output?.['agentRunId'] ?? s.meta['agentRunId'];
      return typeof id === 'string' ? [id] : [];
    });
  return [...new Set(ids)];
}

function ChangesWithoutEvidence({ detail }: { detail: RunDetail }) {
  return (
    <>
      <Part title={t('changes')}>
        <ModuleSlot name="workflow.run.diff" props={{ agentRunIds: agentRunsNewestFirst(detail) }} />
      </Part>
      <Part title={t('risks')}>
        <p className="text-sm text-muted">{t('noRisks')}</p>
      </Part>
    </>
  );
}

function WorkflowDecisionDetails({ kind, runId, nodeId }: { kind: WorkflowKind; runId: Id; nodeId: string | undefined }) {
  const query = useRunDetail(runId);
  const catalog = useCatalog().data;
  if (query.isPending) return <Skeleton className="h-24" />;
  if (query.isError) return <ErrorState title={t('loadFailed')} error={query.error} onRetry={() => void query.refetch()} />;
  const detail = query.data;
  const memberName = (id: Id) => catalog?.members.find((m) => m.id === id)?.name ?? tr('user');
  const approval = kind === 'workflow_gate' ? detail.approvals.findLast((a) => a.nodeId === nodeId) : undefined;
  const reason = kind === 'workflow_review' && nodeId ? latestSteps(detail.run.steps)[nodeId]?.review?.reason : undefined;
  return (
    <div className="space-y-5" data-testid="workflow-decision-details">
      <Facts detail={detail} nodeId={nodeId} catalog={catalog} />
      <Part title={t('asked')}>
        <p className="text-sm">{t(ASKED_BY_KIND[kind])}</p>
        {reason && <p className="text-sm break-words whitespace-pre-wrap">{reason}</p>}
        {approval && <GateQuestion approval={approval} memberName={memberName} />}
      </Part>
      {detail.restricted ? (
        <p className="text-sm text-muted">{tr('privateRunMember')}</p>
      ) : (
        <>
          <EvidencePackView runId={runId} decided={false} readOnly fallback={<ChangesWithoutEvidence detail={detail} />} />
          <Documents artifacts={detail.artifacts} />
        </>
      )}
    </div>
  );
}

export function WorkflowDecisionDetailsSlot({ decision }: DecisionDetailsSlotProps) {
  const { nodeId, workflowRunId } = decision.ref;
  const runId = decision.kind === 'flow_budget' ? workflowRunId : decision.ref['runId'];
  if (!isWorkflowKind(decision.kind) || !runId) return null;
  return <WorkflowDecisionDetails kind={decision.kind} runId={runId} nodeId={nodeId} />;
}
