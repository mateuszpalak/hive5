import type { ReactNode } from 'react';
import type { AgentRunDetailResponse, Id } from '@hive/contracts';
import type { DecisionDetailsSlotProps } from '@/shell';
import { ErrorState, Markdown, Skeleton } from '@/ui';
import { useRun } from './api';
import { toolLabel } from './ApprovalCard';
import { decisionDetailsMessages } from './decision-details.messages';
import { pretty, runTitle } from './format';
import { useRunPlans } from './plan-first';
import { RunDiff } from './review/RunDiff';
import { FactChip } from './run/FactChip';
import { RunPayerFact } from './run/RunHeaderParts';

const { t } = decisionDetailsMessages;

const KINDS_OF_A_RUN: ReadonlySet<string> = new Set(['tool_approval', 'plan', 'limit_pause', 'flow_budget']);

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-sm font-medium text-ink">{title}</h3>
      {children}
    </section>
  );
}

function AskedOperation({ approval }: { approval: AgentRunDetailResponse['approvals'][number] }) {
  const tool = toolLabel(approval.tool);
  return (
    <Part title={t('asked')}>
      {tool && <p className="text-sm text-muted">{tool}</p>}
      {approval.detail && <Markdown>{approval.detail}</Markdown>}
      {approval.input !== null && approval.input !== undefined && <pre className="max-h-72 overflow-auto rounded-md bg-raised p-2 font-mono text-xs scrollbar-thin">{pretty(approval.input)}</pre>}
    </Part>
  );
}

function WaitingPlan({ runId, planId }: { runId: Id; planId: Id }) {
  const plan = useRunPlans(runId).data?.find((p) => p.id === planId);
  if (!plan) return null;
  return (
    <Part title={t('plan')}>
      <Markdown>{plan.markdown}</Markdown>
    </Part>
  );
}

function RunDecisionDetails({ runId, approvalId, planId }: { runId: Id; approvalId: Id | undefined; planId: Id | undefined }) {
  const query = useRun(runId);
  if (query.isPending) return <Skeleton className="h-24" />;
  if (query.isError) return <ErrorState title={t('loadFailed')} error={query.error} onRetry={() => void query.refetch()} />;
  const { run, agent, approvals } = query.data;
  const approval = approvals.find((a) => a.id === approvalId);
  return (
    <div className="space-y-5" data-testid="agent-decision-details">
      <div className="flex flex-wrap gap-1.5">
        {agent && <FactChip label={t('agent')}>{agent.name}</FactChip>}
        <RunPayerFact run={run} />
      </div>
      {run.privateView ? (
        <p className="text-sm text-muted">{t('private')}</p>
      ) : (
        <>
          {approval && <AskedOperation approval={approval} />}
          {planId && <WaitingPlan runId={runId} planId={planId} />}
          <Part title={t('task')}>
            <p className="text-sm break-words whitespace-pre-wrap">{runTitle(run, 600)}</p>
          </Part>
          <Part title={t('changes')}>
            <RunDiff agentRunIds={[runId]} />
          </Part>
        </>
      )}
    </div>
  );
}

export function AgentDecisionDetailsSlot({ decision }: DecisionDetailsSlotProps) {
  const { runId, approvalId, planId } = decision.ref;
  if (!KINDS_OF_A_RUN.has(decision.kind) || !runId) return null;
  return <RunDecisionDetails runId={runId} approvalId={approvalId} planId={planId} />;
}
