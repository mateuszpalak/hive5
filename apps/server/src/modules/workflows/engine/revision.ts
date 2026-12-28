import type { Id, JsonObject, StartWorkflowRevisionInput, StartWorkflowRevisionResult, WorkflowRunLongFlow, WorkflowRunRevision, WorkflowRunRunningDetails } from '@hive/contracts';
import { badRequest, conflict, forbidden, HttpError, notFound, sm } from '../../../sdk.ts';
import { runProvenance } from '../gates.ts';
import { decisionOptions, indexGraph } from '../graph.ts';
import { conversationTexts, hideConversation } from '../conversation-text.ts';
import { flowIdOf, revisionContext, revisionIdempotencyKey, revisionPlan } from '../revision.ts';
import { recordRework } from '../results/recording.ts';
import { copyStepBrowserChecks } from '../evidence/browser-store.ts';
import { copyStepEvidence } from '../evidence/store.ts';
import * as store from '../store.ts';
import type { RunRow } from '../types.ts';
import { runLongFlowOf } from '../store.ts';
import { completeStep } from './complete.ts';
import { clock, type EngineCore } from './core.ts';
import { cancelRun } from './lifecycle.ts';
import { linkRunToTask } from './start.ts';

async function revisionTarget(core: EngineCore, original: RunRow, input: StartWorkflowRevisionInput) {
  const graph = await core.graphFor(original.workflowId, original.workflowVersion);
  const idx = indexGraph(graph);
  const node = idx.nodes.get(input.nodeId);
  if (!node || node.kind !== 'decision') throw badRequest(sm('revisionNotDecisionPoint'));
  const option = decisionOptions(graph, input.nodeId).find((o) => o.key === input.key);
  if (!option) throw badRequest(sm('unknownDecisionOption'));
  const decided = (await store.latestSteps(core.ctx.db, original.id)).find((st) => st.nodeId === input.nodeId);
  const previousKey = typeof decided?.output?.['choice'] === 'string' ? decided.output['choice'] : null;
  if (!decided || decided.status !== 'succeeded' || !previousKey) throw conflict(sm('revisionStepNotDecided'));
  if (previousKey === input.key) throw badRequest(sm('revisionSameOption'));
  const nodeLabel = node.label || node.id;
  return { idx, option, decided, previousKey, nodeLabel };
}

async function textsHiddenFrom(core: EngineCore, original: RunRow, userId: Id): Promise<string[]> {
  const texts = conversationTexts(original.context);
  if (!texts.length || !original.taskId) return texts;
  const conversation = await core.ctx.services.optional('tasks')?.readConversation(original.taskId, { kind: 'person', userId });
  return conversation?.readable ? texts.filter((text) => text !== conversation.transcript) : texts;
}

async function stopFlowRuns(core: EngineCore, input: StartWorkflowRevisionInput, flowId: Id, nodeLabel: string) {
  const running = await store.activeFlowRuns(core.ctx.db, flowId);
  if (running.length && !input.stopRunning) {
    const details: WorkflowRunRunningDetails = { runIds: running.map((r) => r.id), nodeId: input.nodeId, nodeLabel };
    throw new HttpError(409, 'workflow_run_running', sm('revisionRunRunning', { step: nodeLabel }), details);
  }
  const user = await core.ctx.identity.getUser(input.actingUserId);
  const who = user?.name ?? input.actingUserId;
  const stoppedRunIds: Id[] = [];
  for (const r of running) {
    try {
      await cancelRun(core, { runId: r.id, actingUserId: input.actingUserId, reason: `Stopped by ${who} for a revision from "${nodeLabel}"` });
      stoppedRunIds.push(r.id);
    } catch (err) {
      if (!(err instanceof HttpError && err.status === 409)) throw err;
    }
  }
  return { stoppedRunIds, user };
}

export async function startRevision(core: EngineCore, input: StartWorkflowRevisionInput): Promise<StartWorkflowRevisionResult> {
  if (input.via !== 'app') throw forbidden(sm('revisionApiToken'));
  const original = await store.getRunRow(core.ctx.db, input.runId);
  if (!original) throw notFound(sm('runNotFound'));
  const role = await core.ctx.identity.getOrgRole(input.actingUserId, original.orgId);
  if (!role) throw forbidden(sm('noAccessRun'));
  await core.assertModuleOn(original.orgId);
  const key = revisionIdempotencyKey(original.id, input.nodeId, input.requestId);
  const existing = await store.getRunByIdempotencyKey(core.ctx.db, original.orgId, key);
  if (existing) return { run: (await core.view(existing.id))!, stoppedRunIds: [], replayed: true };

  const { idx, option, decided, previousKey, nodeLabel } = await revisionTarget(core, original, input);

  const flowId = flowIdOf(original);
  const { stoppedRunIds, user } = await stopFlowRuns(core, input, flowId, nodeLabel);
  const who = user?.name ?? input.actingUserId;

  const def = await store.getDefinition(core.ctx.db, original.workflowId);
  const latest = await store.latestSteps(core.ctx.db, original.id);
  const planned = revisionPlan(idx, input.nodeId, latest, original.state.edges);
  const hiddenTexts = await textsHiddenFrom(core, original, input.actingUserId);
  const context = hideConversation(revisionContext(original, planned.copy), hiddenTexts);
  const comment = input.comment?.trim() || null;
  const info: WorkflowRunRevision = { runId: original.id, nodeId: input.nodeId, key: input.key, previousKey, decisionId: input.decisionId ?? null, requestedBy: input.actingUserId, comment };
  const derived = runProvenance({ startedBy: { kind: 'user', id: input.actingUserId } }, input.actingUserId);
  const provenance = { ...derived, sourceId: original.id, onBehalfOfOwner: derived.onBehalfOfOwner && original.provenance?.onBehalfOfOwner !== false };
  const lf = runLongFlowOf(original);
  const longFlow: WorkflowRunLongFlow | null = lf ? { settings: { ...lf.settings, planFirstAtStart: false }, enabledBy: input.actingUserId, via: 'app', source: lf.source } : null;
  const clockNow = clock();
  const short = original.id.slice(0, 8);
  const choice: JsonObject = {
    ...(decided.output ?? {}),
    waiting: false,
    choice: option.key,
    choiceLabel: option.label,
    edgeId: option.edgeId,
    decidedBy: 'person',
    decidedById: input.actingUserId,
    decidedByName: user?.name ?? null,
    previousChoice: previousKey,
    revisionOf: original.id,
    ...(comment ? { comment } : { comment: null }),
  };

  const created = await core.ctx.db.begin(async (tx) => {
    const row = await store.insertRun(tx, {
      workflowId: original.workflowId,
      workflowVersion: original.workflowVersion,
      orgId: original.orgId,
      projectId: original.projectId,
      taskId: original.taskId,
      context,
      startedBy: { kind: 'user', id: input.actingUserId },
      actingUserId: input.actingUserId,
      idempotencyKey: key,
      provenance,
      longFlow,
      edges: planned.edges,
      revision: { of: original.id, fromNode: input.nodeId, flowId, info },
    });
    if (!row) return null;
    const stepMap = new Map<Id, Id>();
    for (const st of planned.copy) {
      const copy = await store.copyStep(tx, row.id, st, `[${clockNow}] Copied from run ${short} (revision from "${nodeLabel}")\n`, hiddenTexts);
      stepMap.set(st.id, copy.id);
      await copyStepEvidence(tx, st.id, row.id, copy.id);
      await copyStepBrowserChecks(tx, { runId: original.id, stepId: st.id }, { runId: row.id, stepId: copy.id });
      if (st.nodeKind === 'approval') await store.copyDecidedApproval(tx, st.id, row.id, copy.id);
    }
    await store.insertSteps(
      tx,
      row.id,
      planned.fresh.map((nodeId) => ({ nodeId, nodeKind: idx.nodes.get(nodeId)!.kind, attempt: 1 })),
    );
    const [point] = await store.insertSteps(tx, row.id, [
      {
        nodeId: input.nodeId,
        nodeKind: 'decision',
        attempt: 1,
        status: 'running',
        log: `[${clockNow}] Revision of run ${short}: ${who} changed the choice from ${previousKey} to ${option.key}. ${option.label}${comment ? `: ${comment}` : ''}\n`,
      },
    ]);
    await store.updateStep(tx, point!.id, { input: hideConversation(decided.input, hiddenTexts), started: true, meta: { revisionChoice: choice } });
    await recordRework(tx, { runId: row.id, stepId: point!.id, cause: 'decision_changed' });
    await store.copyArtifacts(tx, original.id, row.id, stepMap, planned.rerun);
    return { row, pointId: point!.id };
  });
  if (!created) {
    const again = await store.getRunByIdempotencyKey(core.ctx.db, original.orgId, key);
    if (!again) throw conflict(sm('couldNotStartRun'));
    return { run: (await core.view(again.id))!, stoppedRunIds, replayed: true };
  }
  await core.ctx.audit({
    orgId: original.orgId,
    actor: { kind: 'user', id: input.actingUserId },
    action: 'workflow.run.revision_started',
    target: created.row.id,
    data: {
      revisionOf: original.id,
      nodeId: input.nodeId,
      from: previousKey,
      to: option.key,
      flowId,
      copiedSteps: planned.copy.length,
      stoppedRunIds,
      ...(input.decisionId ? { decisionId: input.decisionId } : {}),
    },
  });
  if (created.row.taskId) void core.track(linkRunToTask(core, created.row.taskId, created.row.id));
  const name = def?.name ?? 'Workflow';
  await core.emit(created.row, { steps: [], run: true }, name);
  await core.emit(original, { steps: [], run: true }, name);
  await completeStep(core, created.pointId, { status: 'succeeded', output: choice, log: `Continues along ${option.key}. ${option.label}` });
  return { run: (await core.view(created.row.id, name))!, stoppedRunIds, replayed: false };
}
