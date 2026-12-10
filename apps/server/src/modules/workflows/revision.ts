import type { Id, JsonObject } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import { forwardReachable, type GraphIndex } from './graph.ts';
import * as store from './store.ts';
import type { EdgeStateMap, RunRow, StepRow } from './types.ts';

export const INTERNAL_ACTIONS: ReadonlySet<string> = new Set(['hive.set', 'hive.save_artifact']);

export function flowIdOf(run: Pick<RunRow, 'id' | 'flowId'>): Id {
  return run.flowId ?? run.id;
}

export function revisionIdempotencyKey(runId: Id, nodeId: string, requestId: string): string {
  return `revision:${runId}:${nodeId}:${requestId}`.slice(0, 300);
}

export interface RevisionPlan {
  rerun: Set<string>;
  copy: StepRow[];
  fresh: string[];
  edges: EdgeStateMap;
}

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
    if (state && copied.has(e.source) && !idx.backEdges.has(e.id)) edges[e.id] = state;
  }
  return { rerun, copy, fresh, edges };
}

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
