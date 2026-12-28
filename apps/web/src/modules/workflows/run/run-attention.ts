import { parsePayerBlock, parseRunnerHold, type Id, type WorkflowNode } from '@hive/contracts';
import { latestSteps } from '../graph-utils';
import type { Approval, RunDetail, RunStep } from '../types';
import { runColumnLayout } from './run-layout';

export type AttentionKind = 'gate' | 'decision' | 'human_task' | 'review' | 'payer' | 'device' | 'budget' | 'waiting' | 'failed';

export interface AttentionItem {
  node: WorkflowNode;
  step: RunStep;
  kind: AttentionKind;
  mine: boolean;
  approval: Approval | null;
}

export interface Viewer {
  userId: Id;
  isAdmin: boolean;
}

export function orderedStepNodes(graph: RunDetail['graph']): WorkflowNode[] {
  return runColumnLayout(graph)
    .nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end')
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
}

export function isRunPrincipal(run: RunDetail['run'], userId: Id): boolean {
  return (run.startedBy.kind === 'user' && run.startedBy.id === userId) || run.payer?.userId === userId;
}

function gateIsMine(detail: RunDetail, approval: Approval, viewer: Viewer): boolean {
  return detail.gateAccess?.[approval.id]?.canDecide ?? (approval.approverIds.includes(viewer.userId) && !approval.decisions.some((d) => d.userId === viewer.userId));
}

function blockedItem(detail: RunDetail, node: WorkflowNode, step: RunStep, viewer: Viewer): Omit<AttentionItem, 'node' | 'step'> {
  const manages = isRunPrincipal(detail.run, viewer.userId) || viewer.isAdmin;
  if (node.kind === 'approval') {
    const approval = detail.approvals.findLast((a) => a.stepId === step.id && a.status === 'pending') ?? null;
    return { kind: 'gate', mine: approval !== null && gateIsMine(detail, approval, viewer), approval };
  }
  if (node.kind === 'decision') return { kind: 'decision', mine: manages, approval: null };
  if (node.kind === 'human_task') {
    const assignee = step.meta['assigneeId'];
    return { kind: 'human_task', mine: typeof assignee === 'string' ? assignee === viewer.userId : manages, approval: null };
  }
  const hold = parseRunnerHold(step.output?.['runnerHold']);
  if (hold) return { kind: 'device', mine: hold.state === 'blocked' && manages, approval: null };
  const block = parsePayerBlock(step.output);
  if (block) return { kind: 'payer', mine: block.payerId === viewer.userId, approval: null };
  if (step.output?.['flowBudgetParked'] === true) return { kind: 'budget', mine: manages, approval: null };
  return { kind: 'waiting', mine: false, approval: null };
}

export function attentionItems(detail: RunDetail, viewer: Viewer): AttentionItem[] {
  const { run, graph } = detail;
  if (run.status === 'succeeded' || run.status === 'cancelled') return [];
  const latest = latestSteps(run.steps);
  const manages = isRunPrincipal(run, viewer.userId) || viewer.isAdmin;
  const items = orderedStepNodes(graph).flatMap((node): AttentionItem[] => {
    const step = latest[node.id];
    if (step?.status === 'needs_review') return [{ node, step, kind: 'review', mine: manages, approval: null }];
    if (step?.status === 'failed') return [{ node, step, kind: 'failed', mine: manages, approval: null }];
    if (step?.status === 'blocked' && run.status !== 'failed') return [{ node, step, ...blockedItem(detail, node, step, viewer) }];
    return [];
  });
  return items.sort((a, b) => Number(b.mine) - Number(a.mine));
}

export interface RunProgress {
  done: number;
  skipped: number;
  total: number;
  running: WorkflowNode[];
}

export function runProgress(detail: RunDetail): RunProgress {
  const latest = latestSteps(detail.run.steps);
  const nodes = orderedStepNodes(detail.graph);
  const withStatus = (status: RunStep['status']) => nodes.filter((n) => latest[n.id]?.status === status);
  return { done: withStatus('succeeded').length, skipped: withStatus('skipped').length, total: nodes.length, running: withStatus('running') };
}
