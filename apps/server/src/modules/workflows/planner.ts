import type { WorkflowStepStatus } from '@hive/contracts';
import { evaluateBool, truthy, type MatchText } from './expression.ts';
import { classifyEdge, forwardReachable, type GraphIndex } from './graph.ts';

export type EdgeState = 'taken' | 'skipped';
export type EdgeStates = Record<string, EdgeState>;

export interface NodeRuntime {
  status: WorkflowStepStatus;
  attempt: number;
}

export interface Plan {
  start: string[];
  skip: string[];
  edgeUpdates: EdgeStates;
}

export type Readiness = 'ready' | 'skip' | 'wait';

export function nodeReadiness(idx: GraphIndex, nodeId: string, edges: EdgeStates): Readiness {
  const node = idx.nodes.get(nodeId);
  if (!node) return 'wait';
  const forward = (idx.incoming.get(nodeId) ?? []).filter((e) => !idx.backEdges.has(e.id));
  if (node.kind === 'start') return 'ready';
  if (forward.length === 0) return 'skip';
  const states = forward.map((e) => edges[e.id]);
  const anyTaken = states.includes('taken');
  const allSettled = states.every((s) => s !== undefined);
  if (node.config['join'] === 'any') {
    if (anyTaken) return 'ready';
    return allSettled ? 'skip' : 'wait';
  }
  if (!allSettled) return 'wait';
  return anyTaken ? 'ready' : 'skip';
}

export function plan(idx: GraphIndex, nodes: ReadonlyMap<string, NodeRuntime>, edges: EdgeStates): Plan {
  const statuses = new Map<string, WorkflowStepStatus>();
  for (const n of idx.graph.nodes) statuses.set(n.id, nodes.get(n.id)?.status ?? 'pending');
  const working: EdgeStates = { ...edges };
  const result: Plan = { start: [], skip: [], edgeUpdates: {} };
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of idx.graph.nodes) {
      if (statuses.get(n.id) !== 'pending') continue;
      const r = nodeReadiness(idx, n.id, working);
      if (r === 'wait') continue;
      changed = true;
      if (r === 'ready') {
        statuses.set(n.id, 'running');
        result.start.push(n.id);
      } else {
        statuses.set(n.id, 'skipped');
        result.skip.push(n.id);
        for (const e of idx.outgoing.get(n.id) ?? []) {
          if (idx.backEdges.has(e.id)) continue;
          working[e.id] = 'skipped';
          result.edgeUpdates[e.id] = 'skipped';
        }
      }
    }
  }
  return result;
}

export interface EdgeEvaluation {
  states: EdgeStates;
  loops: string[];
  errors: string[];
}

export function evaluateEdges(idx: GraphIndex, nodeId: string, scope: Record<string, unknown>, match?: MatchText): EdgeEvaluation {
  const node = idx.nodes.get(nodeId);
  const out: EdgeEvaluation = { states: {}, loops: [], errors: [] };
  if (!node) return out;
  const outgoing = idx.outgoing.get(nodeId) ?? [];
  const elseEdges: string[] = [];
  let anyTaken = false;
  for (const e of outgoing) {
    const k = classifyEdge(e, node.kind);
    let taken = false;
    switch (k.kind) {
      case 'else':
        elseEdges.push(e.id);
        continue;
      case 'option': {
        const output = scope['output'];
        taken = !!output && typeof output === 'object' && (output as Record<string, unknown>)['edgeId'] === e.id;
        break;
      }
      case 'always':
        taken = true;
        break;
      case 'decision':
        taken = scope['decision'] === k.decision;
        break;
      case 'bool':
        taken = truthy(scope['result']) === k.value;
        break;
      case 'expression':
        try {
          taken = evaluateBool(k.expression, scope, match);
        } catch (err) {
          out.errors.push(`Edge ${e.label || e.id}: ${err instanceof Error ? err.message : String(err)}`);
          taken = false;
        }
        break;
    }
    out.states[e.id] = taken ? 'taken' : 'skipped';
    if (taken) anyTaken = true;
  }
  for (const id of elseEdges) {
    out.states[id] = anyTaken ? 'skipped' : 'taken';
  }
  for (const [id, st] of Object.entries(out.states)) {
    if (st === 'taken' && idx.backEdges.has(id)) out.loops.push(id);
  }
  return out;
}

export function loopBody(idx: GraphIndex, backEdgeId: string): Set<string> {
  const edge = idx.graph.edges.find((e) => e.id === backEdgeId);
  if (!edge) return new Set();
  return forwardReachable(idx, edge.target);
}

export function edgesFrom(idx: GraphIndex, nodeIds: Iterable<string>): string[] {
  const out: string[] = [];
  for (const id of nodeIds) for (const e of idx.outgoing.get(id) ?? []) out.push(e.id);
  return out;
}

export type DerivedRunStatus = 'running' | 'blocked' | 'idle';

export function deriveRunStatus(nodes: ReadonlyMap<string, NodeRuntime>): DerivedRunStatus {
  let blocked = false;
  for (const n of nodes.values()) {
    if (n.status === 'running') return 'running';
    if (n.status === 'blocked' || n.status === 'needs_review') blocked = true;
  }
  return blocked ? 'blocked' : 'idle';
}
