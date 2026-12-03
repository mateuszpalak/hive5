import type { Id, JsonObject } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import { forwardReachable, type GraphIndex } from './graph.ts';
import * as store from './store.ts';
import type { EdgeStateMap, RunRow, StepRow } from './types.ts';

/**
 * PLQ-561 part 6 (D57): revision runs of a workflow from a decision point.
 *
 * A person changes the choice of a decision point ("Change to…" on the agent decision, or the
 * workflows service directly). The original run stays as the record; a new run (`revision_of`,
 * `from_node`) is started by that person, so the usual payer rule applies (D9: the starter pays):
 * - the steps the decision point does not lead to (everything before it, and finished parallel
 *   branches) are copied with their results; their artifacts come along by reference (same
 *   knowledge document); decided gates before the point stay decided;
 * - the decision point takes the changed option and the run continues along that edge;
 * - everything the point leads to (forward edges) runs again with new idempotency keys (the keys
 *   carry the new run id), so integrations do not mistake it for the original's effect;
 * - an action step whose action already had an external effect in an earlier run of the chain
 *   does not run on its own: it waits in `needs_review` ("Run again?", see `repeatedEffect`);
 * - gates the revision reaches wait for people again (D7): an open gate is never inherited;
 * - the revision belongs to the same "Decide and report" flow (`flow_id`), so the flow budget keeps
 *   counting its runs and decisions (PR 7).
 */

/** Actions without an effect outside the run (repeating them is not "sending X again"). */
export const INTERNAL_ACTIONS: ReadonlySet<string> = new Set(['hive.set', 'hive.save_artifact']);

/** The flow a run belongs to: the first run of its revision chain, else the run itself. */
export function flowIdOf(run: Pick<RunRow, 'id' | 'flowId'>): Id {
  return run.flowId ?? run.id;
}

/** The idempotency key of a click: the same click (request id) returns the same revision. */
export function revisionIdempotencyKey(runId: Id, nodeId: string, requestId: string): string {
  return `revision:${runId}:${nodeId}:${requestId}`.slice(0, 300);
}

export interface RevisionPlan {
  /** nodes the revision runs again (the decision point and what it leads to) */
  rerun: Set<string>;
  /** latest steps of the original that are copied as they are */
  copy: StepRow[];
  /** nodes that start fresh (open or failed in the original, or not reached yet) */
  fresh: string[];
  /** edge states of the copied steps' outgoing edges */
  edges: EdgeStateMap;
}

/**
 * Which steps a revision from `nodeId` copies. A copied step is settled (`succeeded` / `skipped`)
 * and not led to by the decision point; anything else starts fresh and runs when its incoming
 * edges are taken (an open gate of a parallel branch therefore opens again and waits for people).
 */
export function revisionPlan(idx: GraphIndex, nodeId: string, latest: readonly StepRow[], originalEdges: EdgeStateMap): RevisionPlan {
  const rerun = forwardReachable(idx, nodeId);
  const byNode = new Map(latest.map((s) => [s.nodeId, s]));
  const copy: StepRow[] = [];
  const fresh: string[] = [];
  for (const node of idx.graph.nodes) {
    if (node.id === nodeId) continue;
    const st = byNode.get(node.id);
    if (!rerun.has(node.id) && st && (st.status === 'succeeded' || st.status === 'skipped')) copy.push(st);
    else fresh.push(node.id);
  }
  const copied = new Set(copy.map((s) => s.nodeId));
  const edges: EdgeStateMap = {};
  for (const e of idx.graph.edges) {
    const state = originalEdges[e.id];
    // a back edge's state belongs to the loop round that took it: never carried over
    if (state && copied.has(e.source) && !idx.backEdges.has(e.id)) edges[e.id] = state;
  }
  return { rerun, copy, fresh, edges };
}

/**
 * The run's context for the revision: the context the original started with (the start step's
 * output), plus what copied `hive.set` steps set. Accepted handoffs of the original are dropped:
 * the person who clicked pays for the revision, nobody else's account is used without their
 * decision for this run (D9).
 */
export function revisionContext(original: RunRow, copied: readonly StepRow[]): JsonObject {
  const start = copied.find((s) => s.nodeKind === 'start');
  const started = start?.output?.['context'];
  const base: JsonObject = started && typeof started === 'object' && !Array.isArray(started) ? { ...(started as JsonObject) } : { ...original.context };
  for (const st of copied) {
    if (st.nodeKind !== 'action' || st.status !== 'succeeded' || st.input['action'] !== 'hive.set') continue;
    const values = st.output?.['values'];
    if (values && typeof values === 'object' && !Array.isArray(values)) Object.assign(base, values);
  }
  delete base['stepExecutors'];
  return base;
}

export interface RepeatedEffect {
  runId: Id;
  stepId: Id;
  action: string;
  at: string | null;
  output: JsonObject | null;
}

/**
 * An action step of a revision run whose action already reached its integration in an earlier run
 * of the chain (the original, the revision it revises …): `meta.actionStartedAt` is set before the
 * call, so it marks "an effect may exist". Internal actions don't count, and neither does an
 * attempt a person sent back with "Retry" after the review (they chose to run it again).
 */
export async function repeatedEffect(db: Queryable, run: Pick<RunRow, 'id' | 'revisionOf'>, nodeId: string, action: string): Promise<RepeatedEffect | null> {
  if (!run.revisionOf || INTERNAL_ACTIONS.has(action)) return null;
  const own = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM workflow_steps WHERE run_id = ${run.id} AND node_id = ${nodeId} AND review->>'decision' = 'retry'`;
  if ((own[0]?.n ?? 0) > 0) return null;
  let runId: Id | null = run.revisionOf;
  for (let depth = 0; runId && depth < 50; depth++) {
    const rows = await db<StepRow[]>`
      SELECT * FROM workflow_steps WHERE run_id = ${runId} AND node_id = ${nodeId} AND meta ? 'actionStartedAt'
        AND NOT (meta ? 'copiedFrom')
      ORDER BY (status = 'succeeded') DESC, attempt DESC LIMIT 1`;
    const hit = rows[0];
    if (hit) {
      return {
        runId,
        stepId: hit.id,
        action: typeof hit.input['action'] === 'string' ? hit.input['action'] : action,
        at: typeof hit.meta['actionStartedAt'] === 'string' ? hit.meta['actionStartedAt'] : null,
        output: hit.output,
      };
    }
    const parent: RunRow | null = await store.getRunRow(db, runId);
    runId = parent?.revisionOf ?? null;
  }
  return null;
}
