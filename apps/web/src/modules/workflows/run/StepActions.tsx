import { isRecord, parsePayerBlock, parseRunnerHold, type WorkflowNode } from '@hive/contracts';
import { HandoffButton } from '@/shell';
import { DecisionBox } from '../DecisionBox';
import { useGateDocument } from '../document-review/use-gate-document';
import { EvidencePackView } from '../evidence/EvidencePack';
import { GateDecisionCard } from '../GateDecision';
import { workflowsMessages } from '../messages';
import type { Approval, Catalog, RunDetail, RunStep } from '../types';
import { PayerBlockedBox } from './PayerBlocked';
import { ReviewBox } from './ReviewBox';
import { HumanTaskBox, ManualResultBox, RunnerHoldBox } from './step-boxes';

const { t: tr } = workflowsMessages;

interface StepActionsProps {
  detail: RunDetail;
  node: WorkflowNode;
  step: RunStep;
  current: boolean;
  catalog: Catalog | undefined;
}

function StepHandoff({ detail, node }: Pick<StepActionsProps, 'detail' | 'node'>) {
  return <HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId: node.id, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || node.id}` }} />;
}

function AgentActions({ detail, node, step, catalog }: StepActionsProps) {
  const remote = Boolean(node.config['remoteAgent'] || node.config['remoteAgentId']);
  if (step.status === 'failed' && !remote) {
    return (
      <div className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="text-muted">{tr('theAgentDidNotStart')}</span>
        <StepHandoff detail={detail} node={node} />
      </div>
    );
  }
  if (step.status !== 'blocked') return null;
  const payerBlock = parsePayerBlock(step.output);
  const hold = parseRunnerHold(step.output?.['runnerHold']);
  return (
    <>
      {payerBlock && <PayerBlockedBox detail={detail} step={step} label={node.label || node.id} block={payerBlock} catalog={catalog} />}
      {hold && <RunnerHoldBox runId={detail.run.id} nodeId={node.id} hold={hold} handoff={<StepHandoff detail={detail} node={node} />} />}
    </>
  );
}

function GateStep({ detail, node, current, catalog, approval }: StepActionsProps & { approval: Approval }) {
  const document = useGateDocument(approval, current);
  return (
    <GateDecisionCard
      detail={detail}
      approval={approval}
      catalog={catalog}
      current={current}
      document={document}
      evidence={isRecord(node.config['evidence']) && <EvidencePackView runId={detail.run.id} decided={approval.status !== 'pending'} />}
    />
  );
}

export function StepActions(props: StepActionsProps) {
  const { detail, node, step, current } = props;
  const { run } = detail;
  const approval = node.kind === 'approval' ? detail.approvals.findLast((a) => a.stepId === step.id) : undefined;
  const canFillIn = (node.kind === 'agent' || node.kind === 'action') && current && step.status === 'failed' && run.status !== 'cancelled' && run.status !== 'succeeded';
  return (
    <>
      {current && step.status === 'needs_review' && run.status !== 'cancelled' && <ReviewBox runId={run.id} nodeId={node.id} step={step} run={run} />}
      {approval && <GateStep {...props} approval={approval} />}
      {canFillIn && <ManualResultBox runId={run.id} nodeId={node.id} hasArtifact={Boolean(node.config['artifact'])} />}
      {node.kind === 'agent' && current && <AgentActions {...props} />}
      {node.kind === 'decision' && <DecisionBox runId={run.id} nodeId={node.id} step={step} run={run} current={current} />}
      {node.kind === 'human_task' && <HumanTaskBox runId={run.id} nodeId={node.id} step={step} canComplete={current && (step.status === 'blocked' || step.status === 'running')} />}
    </>
  );
}
