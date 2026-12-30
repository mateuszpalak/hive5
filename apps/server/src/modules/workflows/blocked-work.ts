import type { DashboardDecision, Id, WorkflowGraph, WorkflowStepStatus } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import { classifyEdge, indexGraph } from './graph.ts';

const FINISHED: ReadonlySet<WorkflowStepStatus> = new Set(['succeeded', 'skipped']);

export function stepsAfter(graph: WorkflowGraph, nodeId: string, finished: ReadonlySet<string>): string[] {
  const { nodes, outgoing, backEdges } = indexGraph(graph);
  const seen = new Set([nodeId]);
  const queue = [nodeId];
  for (const id of queue) {
    const source = nodes.get(id);
    if (!source) continue;
    for (const edge of outgoing.get(id) ?? []) {
      const condition = classifyEdge(edge, source.kind);
      const afterRejection = condition.kind === 'decision' && condition.decision === 'reject';
      if (afterRejection || backEdges.has(edge.id) || seen.has(edge.target)) continue;
      seen.add(edge.target);
      queue.push(edge.target);
    }
  }
  return queue.slice(1).filter((id) => !finished.has(id) && nodes.get(id)!.kind !== 'end');
}

export async function withBlockedWork(db: Queryable, decisions: DashboardDecision[]): Promise<DashboardDecision[]> {
  const runIds = [...new Set(decisions.flatMap((d) => d.ref['runId'] ?? []))];
  if (!runIds.length) return decisions;
  const [graphs, steps] = await Promise.all([
    db<{ runId: Id; graph: WorkflowGraph }[]>`
      SELECT r.id AS run_id, v.graph FROM workflow_runs r JOIN workflow_versions v ON v.workflow_id = r.workflow_id AND v.version = r.workflow_version
      WHERE r.id = ANY(${runIds}::uuid[])`,
    db<{ runId: Id; nodeId: string; status: WorkflowStepStatus }[]>`
      SELECT DISTINCT ON (run_id, node_id) run_id, node_id, status FROM workflow_steps
      WHERE run_id = ANY(${runIds}::uuid[]) ORDER BY run_id, node_id, attempt DESC`,
  ]);
  const graphOf = new Map(graphs.map((g) => [g.runId, g.graph]));
  const finishedOf = new Map(runIds.map((id) => [id, new Set(steps.filter((s) => s.runId === id && FINISHED.has(s.status)).map((s) => s.nodeId))]));
  return decisions.map((d) => {
    const { runId, nodeId } = d.ref;
    const graph = runId ? graphOf.get(runId) : undefined;
    if (!runId || !nodeId || !graph) return d;
    return { ...d, blocks: 1 + stepsAfter(graph, nodeId, finishedOf.get(runId)!).length };
  });
}
