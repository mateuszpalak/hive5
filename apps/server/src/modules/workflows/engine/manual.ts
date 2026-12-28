import type { Id, JsonObject, Task, WorkflowStepReview } from '@hive/contracts';
import { badRequest, conflict, notFound, sm } from '../../../sdk.ts';
import { artifactSpec, extractJsonBlock, renderInput } from '../executors.ts';
import { decisionOptions, indexGraph } from '../graph.ts';
import * as store from '../store.ts';
import { readCarry } from '../stored-json.ts';
import type { StepRow, WorkflowRunView } from '../types.ts';
import { advanceLocked } from './advance.ts';
import { completeLocked, completeStep } from './complete.ts';
import { clock, now, OPEN_STEP, TERMINAL, type EngineCore } from './core.ts';
import { saveArtifact } from './lifecycle.ts';

export async function chooseOption(core: EngineCore, input: { runId: Id; nodeId: string; key: string; actingUserId: Id; comment?: string }): Promise<WorkflowRunView> {
  const user = await core.ctx.identity.getUser(input.actingUserId);
  const who = user?.name ?? input.actingUserId;
  const comment = input.comment?.trim() || null;
  const orgId = await core.track(
    core.locks.run(input.runId, async () => {
      const run = await store.getRunRow(core.ctx.db, input.runId);
      if (!run) throw notFound(sm('runNotFound'));
      if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
      const step = (await store.latestSteps(core.ctx.db, run.id)).find((st) => st.nodeId === input.nodeId);
      if (!step || step.nodeKind !== 'decision' || step.status !== 'blocked') throw conflict(sm('stepNotWaitingChoice'));
      const graph = await core.graphFor(run.workflowId, run.workflowVersion);
      const option = decisionOptions(graph, input.nodeId).find((o) => o.key === input.key);
      if (!option) throw badRequest(sm('unknownDecisionOption'));
      await completeLocked(core, step.id, {
        status: 'succeeded',
        output: {
          ...(step.output ?? {}),
          waiting: false,
          choice: option.key,
          choiceLabel: option.label,
          edgeId: option.edgeId,
          decidedBy: 'person',
          decidedById: input.actingUserId,
          decidedByName: user?.name ?? null,
          ...(comment ? { comment } : {}),
        },
        log: `${who} chose ${option.key}. ${option.label}${comment ? `: ${comment}` : ''}`,
      });
      return run.orgId;
    }),
  );
  await core.ctx.audit({
    orgId,
    actor: { kind: 'user', id: input.actingUserId },
    action: 'workflow.decision.chosen',
    target: input.runId,
    data: { nodeId: input.nodeId, key: input.key },
  });
  return (await core.view(input.runId))!;
}

export async function completeHumanTask(core: EngineCore, input: { runId: Id; nodeId: string; actingUserId: Id; comment?: string; failed?: boolean }): Promise<WorkflowRunView> {
  const latest = await store.latestSteps(core.ctx.db, input.runId);
  const step = latest.find((s) => s.nodeId === input.nodeId);
  if (!step || step.nodeKind !== 'human_task') throw notFound(sm('taskNotFoundRun'));
  if (step.status !== 'blocked' && step.status !== 'running') throw conflict(sm('stepNotWaitingDone'));
  const user = await core.ctx.identity.getUser(input.actingUserId);
  const comment = input.comment?.trim() || null;
  const output: JsonObject = { ...(step.output ?? {}), completedBy: input.actingUserId, completedByName: user?.name ?? null, comment };
  await core.track(
    core.locks.run(input.runId, () =>
      completeLocked(
        core,
        step.id,
        input.failed
          ? { status: 'failed', error: comment ? `Not done: ${comment}` : 'Marked as not done', output }
          : { status: 'succeeded', output, log: `Marked as done by ${user?.name ?? input.actingUserId}${comment ? `: ${comment}` : ''}` },
        input.actingUserId,
      ),
    ),
  );
  return (await core.view(input.runId))!;
}

export async function completeStepManually(core: EngineCore, input: { runId: Id; nodeId: string; actingUserId: Id; output: string; comment?: string }): Promise<WorkflowRunView> {
  const text = input.output.trim();
  if (!text) throw badRequest(sm('giveStepResult'));
  const user = await core.ctx.identity.getUser(input.actingUserId);
  const who = user?.name ?? input.actingUserId;
  await core.track(
    core.locks.run(input.runId, async () => {
      const prepared = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
        if (!run) throw notFound(sm('runNotFound'));
        if (run.status === 'succeeded' || run.status === 'cancelled') throw conflict(sm('runAlreadyFinished'));
        const latest = await store.latestSteps(tx, run.id);
        const step = latest.find((st) => st.nodeId === input.nodeId);
        if (!step || (step.nodeKind !== 'agent' && step.nodeKind !== 'action')) throw notFound(sm('agentActionStepNotFoundRun'));
        if (step.status !== 'failed' && !OPEN_STEP.has(step.status)) throw conflict(sm('stepDoesNotNeedFilled'));
        let target = step;
        const changed: StepRow[] = [];
        if (step.status === 'failed') {
          const [fresh] = await store.insertSteps(tx, run.id, [{ nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Filled in by hand\n` }]);
          target = (await store.updateStep(tx, fresh!.id, { status: 'running', started: true }))!;
          changed.push(target);
        } else {
          core.active.get(step.id)?.controller.abort();
        }
        const updatedRun = run.status === 'running' ? run : await store.updateRun(tx, run.id, { status: 'running', error: null, finished: null });
        return { run: updatedRun, step: target, changed };
      });
      await core.emit(prepared.run, { steps: prepared.changed, run: true });

      const graph = await core.graphFor(prepared.run.workflowId, prepared.run.workflowVersion);
      const idx = indexGraph(graph);
      const node = idx.nodes.get(input.nodeId);
      const output: JsonObject = { ...(extractJsonBlock(text) ?? {}), result: text, manual: true, completedBy: input.actingUserId, completedByName: user?.name ?? null };
      if (input.comment?.trim()) output['comment'] = input.comment.trim();
      if (node) {
        const latest = await store.latestSteps(core.ctx.db, prepared.run.id);
        const scope = await core.buildScope(core.ctx.db, prepared.run, latest, idx, await core.workflowName(prepared.run.workflowId));
        const spec = artifactSpec((await renderInput(prepared.run.orgId, node, scope)).input, node);
        if (spec) {
          const art = await saveArtifact(core, {
            runId: prepared.run.id,
            stepId: prepared.step.id,
            nodeId: node.id,
            name: spec.name,
            title: spec.title,
            body: text,
            docType: spec.docType,
            author: { kind: 'user', id: input.actingUserId },
          });
          output['artifact'] = { id: art.id, name: art.name, docId: art.docId };
        }
      }
      await completeLocked(
        core,
        prepared.step.id,
        {
          status: 'succeeded',
          output,
          log: `Result filled in by hand by ${who}${input.comment?.trim() ? `: ${input.comment.trim()}` : ''}`,
        },
        input.actingUserId,
      );
      await core.ctx.audit({
        orgId: prepared.run.orgId,
        actor: { kind: 'user', id: input.actingUserId },
        action: 'workflow.step.completed_manually',
        target: prepared.step.id,
        data: { runId: prepared.run.id, nodeId: input.nodeId },
      });
    }),
  );
  return (await core.view(input.runId))!;
}

export async function reviewStep(core: EngineCore, input: { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; comment?: string; actingUserId: Id }): Promise<WorkflowRunView> {
  const comment = input.comment?.trim() || null;
  const user = await core.ctx.identity.getUser(input.actingUserId);
  const who = user?.name ?? input.actingUserId;
  const orgId = await core.track(
    core.locks.run(input.runId, async () => {
      const prepared = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
        if (!run) throw notFound(sm('runNotFound'));
        if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
        const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === input.nodeId);
        if (!step || step.status !== 'needs_review') throw conflict(sm('stepNotWaitingReview'));
        if (input.decision === 'reject' && !comment) throw badRequest(sm('giveReasonRejection'));
        const review: WorkflowStepReview = {
          ...(step.review ?? { reason: '', requestedAt: now() }),
          decision: input.decision,
          decidedBy: input.actingUserId,
          decidedAt: now(),
          ...(comment ? { comment } : {}),
        };
        const reviewed = await store.updateStep(tx, step.id, { review });
        if (input.decision !== 'retry') return { run, step: reviewed, changed: [] as StepRow[] };
        const closed = await store.updateStep(tx, step.id, {
          status: 'failed',
          error: 'Retried after review',
          appendLog: `[${clock()}] Retry after review by ${who}${comment ? `: ${comment}` : ''}\n`,
          finished: true,
        });
        const [fresh] = await store.insertSteps(tx, run.id, [
          { nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, idempotencyKey: step.idempotencyKey, log: `[${clock()}] Retry after review\n` },
        ]);
        const updatedRun = await store.updateRun(tx, run.id, { status: 'running' });
        return { run: updatedRun, step: closed, changed: [closed, fresh!] };
      });
      if (input.decision === 'retry') {
        await core.emit(prepared.run, { steps: prepared.changed, run: true });
        await advanceLocked(core, prepared.run.id);
      } else if (input.decision === 'accept') {
        await completeLocked(core, prepared.step.id, {
          status: 'succeeded',
          output: { ...(prepared.step.output ?? {}), manual: true, reviewedBy: input.actingUserId, reviewedByName: user?.name ?? null, ...(comment ? { comment } : {}) },
          log: `Marked as done by ${who}${comment ? `: ${comment}` : ''}`,
        });
      } else {
        await completeLocked(core, prepared.step.id, { status: 'failed', error: `Rejected after review: ${comment}`, log: `Rejected by ${who}` });
      }
      return prepared.run.orgId;
    }),
  );
  await core.toOrg(orgId, 'workflow.review.decided', { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId });
  await core.ctx.bus.emit(
    'workflow.review.decided',
    { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId, ...(comment ? { comment } : {}) },
    { audience: { topic: `workflow.run:${input.runId}` } },
  );
  await core.ctx.audit({
    orgId,
    actor: { kind: 'user', id: input.actingUserId },
    action: `workflow.review.${input.decision}`,
    target: input.runId,
    data: { nodeId: input.nodeId, ...(comment ? { comment } : {}) },
  });
  return (await core.view(input.runId))!;
}

export async function skipReviewer(core: EngineCore, input: { runId: Id; nodeId: string; index: number; actingUserId: Id }): Promise<void> {
  await core.track(
    core.locks.run(input.runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
        if (!run || TERMINAL.has(run.status)) throw conflict(sm('reviewerNotWaiting'));
        const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === input.nodeId);
        const blocked = Array.isArray(step?.meta['blockedReviewers']) ? (step.meta['blockedReviewers'] as { index?: unknown; provider?: unknown; model?: unknown }[]) : [];
        const reviewer = blocked.find((r) => r.index === input.index);
        if (!step || step.status !== 'blocked' || !reviewer) throw conflict(sm('reviewerNotWaiting'));
        const carry = readCarry(step.meta, core.ctx.log, step.id);
        const skipped = [
          ...carry.skipped,
          { index: input.index, provider: typeof reviewer.provider === 'string' ? reviewer.provider : '', model: typeof reviewer.model === 'string' ? reviewer.model : null },
        ];
        const closed = await store.updateStep(tx, step.id, {
          status: 'failed',
          error: 'A reviewer was skipped',
          appendLog: `[${clock()}] Reviewer ${input.index + 1} skipped by a person\n`,
          finished: true,
        });
        const [inserted] = await store.insertSteps(tx, run.id, [
          { nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Continues without reviewer ${input.index + 1}\n` },
        ]);
        const fresh = await store.updateStep(tx, inserted!.id, { meta: { reviewCarry: { results: carry.results, skipped } as never } });
        const updated = await store.updateRun(tx, run.id, { status: 'running' });
        return { run: updated, changed: [closed, fresh] };
      });
      await core.emit(res.run, { steps: res.changed, run: true });
      await core.ctx.audit({
        orgId: res.run.orgId,
        actor: { kind: 'user', id: input.actingUserId },
        action: 'workflow.step.reviewer_skipped',
        target: input.runId,
        data: { nodeId: input.nodeId, index: input.index },
      });
      await advanceLocked(core, input.runId);
    }),
  );
}

export async function onTaskChanged(core: EngineCore, task: Task): Promise<void> {
  const rows = await core.ctx.db<StepRow[]>`
    SELECT * FROM workflow_steps WHERE status = 'blocked' AND node_kind = 'human_task' AND meta->>'taskId' = ${task.id}`;
  for (const step of rows) {
    const run = await store.getRunRow(core.ctx.db, step.runId);
    if (!run) continue;
    const graph = await core.graphFor(run.workflowId, run.workflowVersion);
    const node = indexGraph(graph).nodes.get(step.nodeId);
    const doneStatuses = Array.isArray(node?.config['doneStatuses']) ? (node.config['doneStatuses'] as unknown[]).map(String) : ['done'];
    if (!doneStatuses.includes(String(task.status))) continue;
    await completeStep(core, step.id, {
      status: 'succeeded',
      output: { ...(step.output ?? {}), taskId: task.id, taskStatus: String(task.status) },
      log: `Task #${task.number} finished (${task.status})`,
    });
  }
}

export async function onTaskDeleted(core: EngineCore, taskId: Id): Promise<void> {
  const rows = await core.ctx.db<StepRow[]>`
    SELECT * FROM workflow_steps WHERE status = 'blocked' AND node_kind = 'human_task' AND meta->>'taskId' = ${taskId}`;
  for (const step of rows) await completeStep(core, step.id, { status: 'failed', error: 'The linked task was deleted' });
}
