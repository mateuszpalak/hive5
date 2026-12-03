import type { WorkflowStepStatus } from '@hive/contracts';
import { evaluateBool, truthy } from './expression.ts';
import { classifyEdge, forwardReachable, type GraphIndex } from './graph.ts';

/**
 * Pure scheduling logic of the workflow engine (no I/O; unit tested in planner.test.ts).
 *
 * Model:
 * - every node has a "current" step (latest attempt) with a status; nodes not reached yet are `pending`;
 * - every edge has a state once its source settled: `taken` or `skipped` (dead-path elimination);
 * - a pending node becomes ready when its forward incoming edges are settled and at least one is
 *   taken (`join: 'all'`, default) or as soon as one is taken (`join: 'any'`); when all of them are
 *   skipped the node is skipped too and the skip propagates;
 * - back edges (cycles, e.g. "rejected → back to implementation") are excluded from joins; taking
 *   one resets the loop body (target + everything forward-reachable from it) to new pending attempts.
 */

export type EdgeState = 'taken' | 'skipped';
export type EdgeStates = Record<string, EdgeState>;

export interface NodeRuntime {
  status: WorkflowStepStatus;
  attempt: number;
}

export interface Plan {
  /** nodes to start now */
  start: string[];
  /** nodes to mark skipped */
  skip: string[];
  /** new edge states (outgoing edges of skipped nodes) */
  edgeUpdates: EdgeStates;
}

export type Readiness = 'ready' | 'skip' | 'wait';

export function nodeReadiness(idx: GraphIndex, nodeId: string, edges: EdgeStates): Readiness {
  const node = idx.nodes.get(nodeId);
  if (!node) return 'wait';
  const forward = (idx.incoming.get(nodeId) ?? []).filter((e) => !idx.backEdges.has(e.id));
  if (node.kind === 'start') return 'ready';
  if (forward.length === 0) return 'skip'; // orphan: can never be reached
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

/** Compute which pending nodes to start or skip (skips are propagated to a fixpoint). */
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
          if (idx.backEdges.has(e.id)) continue; // skipped loop-backs don't matter for joins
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
  /** back edges that were taken (loops to reset) */
  loops: string[];
  errors: string[];
}

/**
 * Decide which outgoing edges of a finished node are taken. `scope` is the run scope extended with
 * the node's output (`output`, `decision`, `result`, `comment`).
 */
export function evaluateEdges(idx: GraphIndex, nodeId: string, scope: Record<string, unknown>): EdgeEvaluation {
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
        // a decision point: only the chosen option's edge is taken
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
          taken = evaluateBool(k.expression, scope);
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

/** Nodes reset when a loop (back edge) is taken: the target and everything forward-reachable from it. */
export function loopBody(idx: GraphIndex, backEdgeId: string): Set<string> {
  const edge = idx.graph.edges.find((e) => e.id === backEdgeId);
  if (!edge) return new Set();
  return forwardReachable(idx, edge.target);
}

/** Edge ids whose state must be cleared when the given nodes are reset (their outgoing edges). */
export function edgesFrom(idx: GraphIndex, nodeIds: Iterable<string>): string[] {
  const out: string[] = [];
  for (const id of nodeIds) for (const e of idx.outgoing.get(id) ?? []) out.push(e.id);
  return out;
}

export type DerivedRunStatus = 'running' | 'blocked' | 'idle';

/** Status implied by node states (ignoring terminal decisions taken by the engine). */
export function deriveRunStatus(nodes: ReadonlyMap<string, NodeRuntime>): DerivedRunStatus {
  let blocked = false;
  for (const n of nodes.values()) {
    if (n.status === 'running') return 'running';
    // needs_review waits for a person like a gate does
    if (n.status === 'blocked' || n.status === 'needs_review') blocked = true;
  }
  return blocked ? 'blocked' : 'idle';
}
