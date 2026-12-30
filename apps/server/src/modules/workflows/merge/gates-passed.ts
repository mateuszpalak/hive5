import { sm, type ServerMessage, type WorkflowGraph } from '@hive/contracts';
import type { StepRow, WorkflowApproval } from '../types.ts';

export function gateInTheWay(graph: WorkflowGraph, latest: readonly StepRow[], approvals: readonly Pick<WorkflowApproval, 'stepId'>[]): ServerMessage | null {
  const steps = new Map(latest.map((s) => [s.nodeId, s]));
  const opened = new Set(approvals.map((a) => a.stepId));
  const found: { notPassed?: ServerMessage; ahead?: ServerMessage } = {};
  for (const node of graph.nodes) {
    if (node.kind !== 'approval') continue;
    const gate = node.label || node.id;
    const step = steps.get(node.id);
    if (step?.status === 'running' || step?.status === 'blocked' || step?.status === 'needs_review') return sm('mergeGateWaiting', { gate });
    const passed = step?.status === 'succeeded' ? step.output?.['decision'] === 'approve' : step?.status === 'skipped' && !opened.has(step.id);
    if (passed) continue;
    if (!step || step.status === 'pending') found.ahead ??= sm('mergeGateAhead', { gate });
    else found.notPassed ??= sm('mergeGateNotPassed', { gate });
  }
  return found.notPassed ?? found.ahead ?? null;
}
