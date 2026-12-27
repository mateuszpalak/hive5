import type { Id, JsonObject, WorkflowNode } from '@hive/contracts';
import { workflowStepIdempotencyKey, errorMessage } from '@hive/contracts';
import { EXECUTORS, renderInput, type ExecContext } from '../executors.ts';
import { indexGraph, type GraphIndex } from '../graph.ts';
import { deriveRunStatus, plan, type NodeRuntime } from '../planner.ts';
import * as store from '../store.ts';
import type { EdgeStateMap, RunRow, StepOutcome, StepRow } from '../types.ts';
import { completeStep } from './complete.ts';
import { clock, TERMINAL, type ActiveStep, type EngineCore } from './core.ts';
import { refreshGateById } from './gates.ts';
import { saveArtifact } from './lifecycle.ts';

export function advance(core: EngineCore, runId: Id): Promise<void> {
  return core.track(core.locks.run(runId, () => advanceLocked(core, runId)));
}

export async function advanceLocked(core: EngineCore, runId: Id): Promise<void> {
  if (core.closed) return;
  const result = await core.ctx.db.begin(async (tx) => {
    const run = await store.getRunRow(tx, runId, { forUpdate: true });
    if (!run || TERMINAL.has(run.status)) return null;
    const graph = await core.graphFor(run.workflowId, run.workflowVersion);
    const idx = indexGraph(graph);
    const latest = await store.latestSteps(tx, runId);
    const byNode = new Map(latest.map((s) => [s.nodeId, s]));
    const runtime = new Map<string, NodeRuntime>(latest.map((s) => [s.nodeId, { status: s.status, attempt: s.attempt }]));
    const p = plan(idx, runtime, run.state.edges);
    const changed: StepRow[] = [];
    for (const nodeId of p.skip) {
      const st = byNode.get(nodeId);
      if (!st) continue;
      const upd = await store.updateStep(tx, st.id, { status: 'skipped', finished: true });
      changed.push(upd);
      runtime.set(nodeId, { status: 'skipped', attempt: st.attempt });
    }
    const edges: EdgeStateMap = { ...run.state.edges, ...p.edgeUpdates };
    const workflowName = await core.workflowName(run.workflowId);
    const toStart: { step: StepRow; node: WorkflowNode; input: JsonObject; scope: Record<string, unknown> }[] = [];
    if (p.start.length) {
      const scopeBase = await core.buildScope(tx, run, [...byNode.values()], idx, workflowName);
      for (const nodeId of p.start) {
        const st = byNode.get(nodeId);
        const node = idx.nodes.get(nodeId);
        if (!st || !node) continue;
        const scope = { ...scopeBase, prev: previousOutput(idx, nodeId, edges, byNode) };
        const rendered = await renderInput(run.orgId, node, scope);
        const notes = [...rendered.missing.map((m) => `No value for the variable {{${m}}}`), ...rendered.errors.map((e) => `Template error ${e}`)];
        const upd = await store.updateStep(tx, st.id, {
          status: 'running',
          input: rendered.input,
          started: true,
          idempotencyKey: workflowStepIdempotencyKey(run.id, nodeId, st.attempt),
          ...(notes.length ? { appendLog: notes.map((n) => `[${clock()}] ${n}\n`).join('') } : {}),
        });
        changed.push(upd);
        runtime.set(nodeId, { status: 'running', attempt: st.attempt });
        toStart.push({ step: upd, node, input: rendered.input, scope });
      }
    }
    const derived = deriveRunStatus(runtime);
    let updatedRun: RunRow;
    let runChanged = false;
    if (derived === 'idle') {
      updatedRun = await store.updateRun(tx, runId, { status: 'succeeded', edges, finished: true });
      runChanged = true;
    } else {
      const status = derived === 'running' ? 'running' : 'blocked';
      updatedRun = await store.updateRun(tx, runId, { status, edges });
      runChanged = status !== run.status;
    }
    return { run: updatedRun, changed, toStart, runChanged, workflowName, idx };
  });
  if (!result) return;
  await core.emit(result.run, { steps: result.changed, run: result.runChanged }, result.workflowName);
  for (const item of result.toStart) launch(core, result.run, result.workflowName, result.idx, item.node, item.step, item.input, item.scope);
}

function previousOutput(idx: GraphIndex, nodeId: string, edges: EdgeStateMap, byNode: Map<string, StepRow>): JsonObject | null {
  let best: StepRow | null = null;
  for (const e of idx.incoming.get(nodeId) ?? []) {
    if (edges[e.id] !== 'taken') continue;
    const src = byNode.get(e.source);
    if (src && (!best || (src.finishedAt ?? '') > (best.finishedAt ?? ''))) best = src;
  }
  return best?.output ?? null;
}

function launch(core: EngineCore, run: RunRow, workflowName: string, idx: GraphIndex, node: WorkflowNode, step: StepRow, input: JsonObject, scope: Record<string, unknown>): void {
  const controller = new AbortController();
  const active: ActiveStep = { runId: run.id, controller, cancelHooks: [] };
  core.active.set(step.id, active);
  const ownKey = workflowStepIdempotencyKey(run.id, node.id, step.attempt);
  const idempotencyKey = step.idempotencyKey ?? ownKey;
  const ec: ExecContext = {
    ctx: core.ctx,
    run,
    workflowName,
    idx,
    node,
    step,
    input,
    scope,
    signal: controller.signal,
    idempotencyKey,
    recovered: idempotencyKey !== ownKey,
    log: (line) => core.bufferLog(run.id, step.id, line),
    setMeta: async (meta) => {
      await store.updateStep(core.ctx.db, step.id, { meta });
    },
    onCancel: (fn) => {
      if (controller.signal.aborted) void Promise.resolve(fn()).catch(() => {});
      else active.cancelHooks.push(fn);
    },
    saveArtifact: (a) => saveArtifact(core, { runId: run.id, stepId: step.id, nodeId: node.id, ...a, author: { kind: 'system' } }),
    refreshGate: (approvalId) => refreshGateById(core, approvalId),
  };
  const exec = EXECUTORS[node.kind];
  const job = (async () => {
    let outcome: StepOutcome;
    try {
      outcome = await exec(ec);
    } catch (err) {
      core.ctx.log.warn({ err, runId: run.id, nodeId: node.id }, 'workflow step failed');
      outcome = { status: 'failed', error: errorMessage(err) };
    }
    core.active.delete(step.id);
    if (controller.signal.aborted && core.closed) return;
    await completeStep(core, step.id, outcome);
  })();
  core.executors.add(job);
  void job.finally(() => core.executors.delete(job)).catch(() => {});
}
