import type { Actor, Id, KnowledgeDocType } from '@hive/contracts';
import { conflict, notFound, sm } from '../../../sdk.ts';
import * as store from '../store.ts';
import type { StepRow, WorkflowArtifact, WorkflowRunView } from '../types.ts';
import { advanceLocked } from './advance.ts';
import { clock, TERMINAL, type EngineCore } from './core.ts';
import { refreshGate } from './gates.ts';

export async function saveArtifact(
  core: EngineCore,
  input: { runId: Id; stepId: Id | null; nodeId: string | null; name: string; title: string; body: string; author: Actor; docType?: KnowledgeDocType },
): Promise<WorkflowArtifact> {
  const run = await store.getRunRow(core.ctx.db, input.runId);
  if (!run) throw notFound(sm('runNotFound'));
  const knowledge = core.ctx.services.optional('knowledge');
  let docId: Id | null = null;
  if (knowledge) {
    try {
      const doc = await knowledge.write({
        scope: run.projectId ? { kind: 'project', orgId: run.orgId, projectId: run.projectId } : { kind: 'org', orgId: run.orgId },
        type: input.docType ?? 'artifact',
        title: input.title,
        body: input.body,
        tags: ['workflow', 'artifact', `artifact:${input.name}`],
        author: input.author,
      });
      docId = doc.id;
    } catch (err) {
      core.ctx.log.warn({ err, runId: input.runId }, 'saving artifact to knowledge failed; keeping it inline');
    }
  }
  const artifact = await store.insertArtifact(core.ctx.db, {
    runId: input.runId,
    stepId: input.stepId,
    nodeId: input.nodeId,
    name: input.name,
    title: input.title,
    docId,
    body: input.body,
    createdBy: input.author,
  });
  await core.ctx.bus.emit('workflow.artifact.created', { runId: input.runId, artifact }, { audience: { topic: `workflow.run:${input.runId}` } });
  for (const a of await store.listApprovals(core.ctx.db, input.runId)) {
    if (a.status === 'pending' && a.card) void core.track(refreshGate(core, { runId: input.runId, nodeId: a.nodeId }).catch(() => {}));
  }
  if (docId && run.taskId) void core.track(linkDocToTask(core, run.taskId, docId));
  return artifact;
}

async function linkDocToTask(core: EngineCore, taskId: Id, docId: Id): Promise<void> {
  const tasks = core.ctx.services.optional('tasks');
  if (!tasks) return;
  try {
    const task = await tasks.getTask(taskId);
    if (!task || task.links.some((l) => l.kind === 'knowledge' && l.docId === docId)) return;
    await tasks.updateTask(taskId, { links: [...task.links, { kind: 'knowledge', docId }] }, { kind: 'system' });
  } catch (err) {
    core.ctx.log.warn({ err, taskId, docId }, 'linking artifact to task failed');
  }
}

export async function cancelRun(core: EngineCore, input: { runId: Id; actingUserId: Id | null; reason?: string }): Promise<WorkflowRunView> {
  const toAbort: Id[] = [];
  await core.track(
    core.locks.run(input.runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
        if (!run) throw notFound(sm('runNotFound'));
        if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
        const latest = await store.latestSteps(tx, run.id);
        const reason = input.reason?.trim() || 'Cancelled';
        const changed = await core.interruptActive(tx, run.id, latest, null, reason, toAbort);
        await store.cancelPendingApprovals(tx, run.id);
        const updated = await store.updateRun(tx, run.id, { status: 'cancelled', error: reason, finished: true });
        return { run: updated, changed };
      });
      for (const id of toAbort) await core.abortStep(id);
      await core.emit(res.run, { steps: res.changed, run: true });
      await core.ctx.audit({
        orgId: res.run.orgId,
        actor: input.actingUserId ? { kind: 'user', id: input.actingUserId } : { kind: 'system' },
        action: 'workflow.run.cancelled',
        target: input.runId,
      });
    }),
  );
  return (await core.view(input.runId))!;
}

export async function retryRun(core: EngineCore, input: { runId: Id; actingUserId: Id }): Promise<WorkflowRunView> {
  await core.track(
    core.locks.run(input.runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
        if (!run) throw notFound(sm('runNotFound'));
        if (run.status !== 'failed' && run.status !== 'cancelled') throw conflict(sm('onlyRunFailedCancelledRetried'));
        const latest = await store.latestSteps(tx, run.id);
        const failed = latest.filter((s) => s.status === 'failed');
        const fresh = await store.insertSteps(
          tx,
          run.id,
          failed.map((s) => ({ nodeId: s.nodeId, nodeKind: s.nodeKind, attempt: s.attempt + 1, log: `[${clock()}] Retry\n` })),
        );
        const updated = await store.updateRun(tx, run.id, { status: 'running', error: null, finished: null });
        return { run: updated, changed: fresh };
      });
      await core.emit(res.run, { steps: res.changed, run: true });
      await core.ctx.audit({ orgId: res.run.orgId, actor: { kind: 'user', id: input.actingUserId }, action: 'workflow.run.retried', target: input.runId });
      await advanceLocked(core, input.runId);
    }),
  );
  return (await core.view(input.runId))!;
}

export async function onFlowBudgetDecided(core: EngineCore, input: { workflowRunId: Id; action: 'continue' | 'end'; decidedBy: Id | null }): Promise<void> {
  if (input.action === 'end') {
    const run = await store.getRunRow(core.ctx.db, input.workflowRunId);
    if (!run || TERMINAL.has(run.status)) return;
    await cancelRun(core, { runId: run.id, actingUserId: input.decidedBy, reason: 'The flow reached its "Decide and report" budget and was ended' });
    return;
  }
  await core.track(
    core.locks.run(input.workflowRunId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.workflowRunId, { forUpdate: true });
        if (!run || TERMINAL.has(run.status)) return null;
        const parked = (await store.latestSteps(tx, run.id)).filter((st) => st.status === 'blocked' && st.meta?.['flowBudgetParked'] === true);
        if (!parked.length) return null;
        const changed: StepRow[] = [];
        for (const step of parked) {
          changed.push(await store.updateStep(tx, step.id, { status: 'failed', error: 'Parked at the flow budget', appendLog: `[${clock()}] The flow continues\n`, finished: true }));
          const [fresh] = await store.insertSteps(tx, run.id, [
            { nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Continued after the flow budget stop\n` },
          ]);
          changed.push(step.meta['reviewCarry'] ? await store.updateStep(tx, fresh!.id, { meta: { reviewCarry: step.meta['reviewCarry'] } }) : fresh!);
        }
        const updated = await store.updateRun(tx, run.id, { status: 'running' });
        return { run: updated, changed };
      });
      if (!res) return;
      await core.emit(res.run, { steps: res.changed, run: true });
      await advanceLocked(core, res.run.id);
    }),
  );
}
