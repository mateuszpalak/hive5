import type { Id, WorkflowNode, WorkflowStepReview } from '@hive/contracts';
import { notifyUsers, sm, type Queryable } from '../../../sdk.ts';
import { indexGraph, type GraphIndex } from '../graph.ts';
import { runMatcher, withMatches } from '../matches.ts';
import { deriveRunStatus, edgesFrom, evaluateEdges, loopBody, type NodeRuntime } from '../planner.ts';
import { callerContext } from '../run-context.ts';
import { recordCreatedPullRequest, recordRework } from '../results/recording.ts';
import { recordAgentEvidence } from '../evidence/record.ts';
import * as store from '../store.ts';
import type { EdgeStateMap, RunRow, StepOutcome, StepRow } from '../types.ts';
import { advanceLocked } from './advance.ts';
import { clock, now, OPEN_STEP, TERMINAL, type EngineCore } from './core.ts';

export const DEFAULT_MAX_ITERATIONS = 20;
export const MAX_ITERATIONS_CEILING = 100;

export async function completeStep(core: EngineCore, stepId: Id, outcome: StepOutcome): Promise<void> {
  const step = await store.getStep(core.ctx.db, stepId);
  if (!step) return;
  await core.track(core.locks.run(step.runId, () => completeLocked(core, stepId, outcome)));
}

interface Completion {
  tx: Queryable;
  run: RunRow;
  step: StepRow;
  latest: StepRow[];
  log: string;
  idx: GraphIndex;
  node: WorkflowNode | undefined;
  toAbort: Id[];
}

interface CompletionResult {
  run: RunRow;
  changed: StepRow[];
  runChanged: boolean;
  advance: boolean;
  review?: { nodeId: string; title: string; reason: string };
  choice?: { nodeId: string; title: string; question: string };
}

const waitingForPerson = (outcome: Extract<StepOutcome, { status: 'blocked' }>): { waitingSince?: string } => (outcome.output?.['waiting'] === true ? { waitingSince: now() } : {});

async function completeBlocked(c: Completion, outcome: Extract<StepOutcome, { status: 'blocked' }>): Promise<CompletionResult> {
  const { tx, run, step, latest, log, node } = c;
  const stepId = step.id;
  const changed: StepRow[] = [];
  const upd = await store.updateStep(tx, stepId, {
    status: 'blocked',
    ...(outcome.output ? { output: outcome.output } : {}),
    meta: { ...outcome.meta, ...waitingForPerson(outcome) },
    ...(log ? { appendLog: log } : {}),
  });
  changed.push(upd);
  const runtime = new Map<string, NodeRuntime>(latest.map((s) => [s.nodeId, { status: s.id === stepId ? 'blocked' : s.status, attempt: s.attempt }]));
  const status = deriveRunStatus(runtime) === 'running' ? 'running' : 'blocked';
  const updatedRun = status !== run.status ? await store.updateRun(tx, run.id, { status }) : run;
  const choice = node?.kind === 'decision' ? { nodeId: step.nodeId, title: node.label || step.nodeId, question: String(outcome.output?.['question'] ?? '') } : undefined;
  return { run: updatedRun, changed, runChanged: status !== run.status, advance: false, ...(choice ? { choice } : {}) };
}

async function completeNeedsReview(c: Completion, outcome: Extract<StepOutcome, { status: 'needs_review' }>): Promise<CompletionResult> {
  const { tx, run, step, latest, log, node } = c;
  const stepId = step.id;
  const changed: StepRow[] = [];
  const review: WorkflowStepReview = { reason: outcome.reason, requestedAt: now() };
  const upd = await store.updateStep(tx, stepId, {
    status: 'needs_review',
    review,
    error: null,
    ...(outcome.output ? { output: outcome.output } : {}),
    appendLog: `${log}[${clock()}] Review manually: ${outcome.reason}\n`,
  });
  changed.push(upd);
  const runtime = new Map<string, NodeRuntime>(latest.map((s) => [s.nodeId, { status: s.id === stepId ? 'needs_review' : s.status, attempt: s.attempt }]));
  const status = deriveRunStatus(runtime) === 'running' ? 'running' : 'blocked';
  const updatedRun = status !== run.status ? await store.updateRun(tx, run.id, { status }) : run;
  return { run: updatedRun, changed, runChanged: status !== run.status, advance: false, review: { nodeId: step.nodeId, title: node?.label || step.nodeId, reason: outcome.reason } };
}

async function completeFailed(core: EngineCore, c: Completion, outcome: Extract<StepOutcome, { status: 'failed' }>): Promise<CompletionResult> {
  const { tx, run, step, latest, log, node, toAbort } = c;
  const stepId = step.id;
  const changed: StepRow[] = [];
  const upd = await store.updateStep(tx, stepId, {
    status: 'failed',
    error: outcome.error,
    ...(outcome.output ? { output: outcome.output } : {}),
    ...(log ? { appendLog: log } : {}),
    finished: true,
  });
  changed.push(upd);
  changed.push(...(await core.interruptActive(tx, run.id, latest, stepId, 'Stopped: the run ended with an error', toAbort)));
  const updatedRun = await store.updateRun(tx, run.id, {
    status: 'failed',
    error: `${node?.label || step.nodeId}: ${outcome.error}`,
    finished: true,
  });
  return { run: updatedRun, changed, runChanged: true, advance: false };
}

async function completeSucceeded(core: EngineCore, c: Completion, outcome: Extract<StepOutcome, { status: 'succeeded' }>): Promise<CompletionResult> {
  const { tx, run, step, latest, log, idx, node, toAbort } = c;
  const stepId = step.id;
  const changed: StepRow[] = [];
  const upd = await store.updateStep(tx, stepId, {
    status: 'succeeded',
    output: outcome.output,
    error: null,
    ...(log ? { appendLog: log } : {}),
    finished: true,
  });
  changed.push(upd);
  await recordCreatedPullRequest(tx, run, step, outcome.output);
  if (node) await recordAgentEvidence(core.ctx, tx, run, upd, node);
  let context = run.context;
  if (outcome.contextPatch) context = { ...context, ...callerContext(outcome.contextPatch) };

  if (node?.kind === 'end') {
    changed.push(...(await core.interruptActive(tx, run.id, latest, stepId, 'The run ended in another node', toAbort, 'skipped')));
    const end = outcome.output['outcome'] === 'failed' ? 'failed' : outcome.output['outcome'] === 'cancelled' ? 'cancelled' : 'succeeded';
    const message = typeof outcome.output['message'] === 'string' ? outcome.output['message'] : null;
    const updatedRun = await store.updateRun(tx, run.id, {
      status: end,
      error: end !== 'succeeded' ? message || `Ended in the node "${node.label || node.id}"` : null,
      context,
      finished: true,
    });
    return { run: updatedRun, changed, runChanged: true, advance: false };
  }

  const latestNow = latest.map((s) => (s.id === stepId ? upd : s));
  const workflowName = await core.workflowName(run.workflowId);
  const scope = await core.buildScope(tx, { ...run, context }, latestNow, idx, workflowName);
  const out = outcome.output as Record<string, unknown>;
  const edgeScope = { ...scope, output: out, decision: out['decision'], result: out['result'], comment: out['comment'] };
  const ev = await withMatches(runMatcher(run.orgId), (match) => evaluateEdges(idx, step.nodeId, edgeScope, match));
  let edges: EdgeStateMap = { ...run.state.edges, ...ev.states };
  if (ev.errors.length) {
    const s2 = await store.updateStep(tx, stepId, { appendLog: ev.errors.map((e) => `[${clock()}] ${e}\n`).join('') });
    changed[changed.length - 1] = s2;
  }

  if (ev.loops.length) {
    const body = new Set<string>();
    for (const id of ev.loops) for (const n of loopBody(idx, id)) body.add(n);
    const maxIterations = Math.min(Number(idx.nodes.get(step.nodeId)?.config['maxIterations'] ?? DEFAULT_MAX_ITERATIONS) || DEFAULT_MAX_ITERATIONS, MAX_ITERATIONS_CEILING);
    const tooMany = latestNow.filter((s) => body.has(s.nodeId) && s.attempt >= maxIterations);
    if (tooMany.length) {
      const updatedRun = await store.updateRun(tx, run.id, {
        status: 'failed',
        error: `The loop repeat limit was exceeded (${maxIterations})`,
        context,
        edges,
        finished: true,
      });
      changed.push(...(await core.interruptActive(tx, run.id, latestNow, stepId, 'Stopped: repeat limit', toAbort)));
      return { run: updatedRun, changed, runChanged: true, advance: false };
    }
    const inBody = latestNow.filter((s) => body.has(s.nodeId));
    changed.push(...(await core.interruptActive(tx, run.id, inBody, stepId, 'Stopped: going back in the loop', toAbort, 'skipped')));
    const cleared = new Set(edgesFrom(idx, body));
    edges = Object.fromEntries(Object.entries(edges).filter(([id]) => !cleared.has(id)));
    const fresh = await store.insertSteps(
      tx,
      run.id,
      inBody.filter((s) => s.status !== 'pending').map((s) => ({ nodeId: s.nodeId, nodeKind: s.nodeKind, attempt: s.attempt + 1 })),
    );
    changed.push(...fresh);
    const agentWorksAgain = fresh.some((s) => s.nodeKind === 'agent');
    if (agentWorksAgain && step.nodeKind !== 'approval') await recordRework(tx, { runId: run.id, stepId, cause: 'review_loop' });
    const backTo = ev.loops.map((id) => idx.nodes.get(idx.graph.edges.find((e) => e.id === id)?.target ?? '')?.label).filter(Boolean);
    const s3 = await store.updateStep(tx, stepId, { appendLog: `[${clock()}] Back to: ${backTo.join(', ')}\n` });
    changed.push(s3);
  }
  const updatedRun = await store.updateRun(tx, run.id, { edges, context });
  return { run: updatedRun, changed, runChanged: outcome.contextPatch !== undefined, advance: true };
}

export async function completeLocked(core: EngineCore, stepId: Id, outcome: StepOutcome, completedBy?: Id): Promise<void> {
  const toAbort: Id[] = [];
  const result = await core.ctx.db.begin(async (tx) => {
    const step0 = await store.getStep(tx, stepId);
    if (!step0) return null;
    const run = await store.getRunRow(tx, step0.runId, { forUpdate: true });
    if (!run) return null;
    const step = (await store.getStep(tx, stepId))!;
    const latest = await store.latestSteps(tx, run.id);
    const isCurrent = latest.some((s) => s.id === step.id);
    if (!isCurrent || !OPEN_STEP.has(step.status)) return null;
    if (completedBy) await store.updateStep(tx, stepId, { meta: { completedBy } });
    const log = core.takeLog(stepId) + (outcome.log ? `[${clock()}] ${outcome.log}\n` : '');

    if (TERMINAL.has(run.status)) {
      const upd = await store.updateStep(tx, stepId, {
        status: outcome.status === 'blocked' || outcome.status === 'needs_review' ? 'failed' : outcome.status,
        ...(outcome.status === 'failed' ? { error: outcome.error } : outcome.status === 'blocked' || outcome.status === 'needs_review' ? { error: 'The run ended' } : {}),
        ...('output' in outcome && outcome.output ? { output: outcome.output } : {}),
        ...(log ? { appendLog: log } : {}),
        finished: true,
      });
      return { run, changed: [upd], runChanged: false, advance: false };
    }

    const graph = await core.graphFor(run.workflowId, run.workflowVersion);
    const idx = indexGraph(graph);
    const c: Completion = { tx, run, step, latest, log, idx, node: idx.nodes.get(step.nodeId), toAbort };
    if (outcome.status === 'blocked') return completeBlocked(c, outcome);
    if (outcome.status === 'needs_review') return completeNeedsReview(c, outcome);
    if (outcome.status === 'failed') return completeFailed(core, c, outcome);
    return completeSucceeded(core, c, outcome);
  });
  if (!result) return;
  for (const id of toAbort) await core.abortStep(id);
  await core.emit(result.run, { steps: result.changed, run: result.runChanged });
  if ('review' in result && result.review) await requestReview(core, result.run, result.review);
  if ('choice' in result && result.choice) await requestChoice(core, result.run, result.choice);
  if (result.advance) await advanceLocked(core, result.run.id);
}

export async function reviewersOf(core: EngineCore, run: RunRow): Promise<Id[]> {
  const members = await core.ctx.identity.listMembers(run.orgId);
  const ids = new Set<Id>(members.filter((m) => m.role === 'owner' || m.role === 'admin').map((m) => m.userId));
  if (run.startedByKind === 'user' && run.startedById) ids.add(run.startedById);
  if (run.actingUserId) ids.add(run.actingUserId);
  const memberIds = new Set(members.map((m) => m.userId));
  return [...ids].filter((id) => memberIds.has(id));
}

async function requestReview(core: EngineCore, run: RunRow, review: { nodeId: string; title: string; reason: string }): Promise<void> {
  try {
    const reviewerIds = await reviewersOf(core, run);
    const workflowName = await core.workflowName(run.workflowId);
    await core.ctx.bus.emit(
      'workflow.review.requested',
      { runId: run.id, nodeId: review.nodeId, reviewerIds, title: review.title, reason: review.reason },
      { audience: [{ users: reviewerIds }, { topic: `workflow.run:${run.id}` }] },
    );
    await notifyUsers(core.ctx, reviewerIds, {
      kind: 'approval',
      title: sm('notify.workflowReview', { title: review.title }),
      body: `${workflowName}: ${review.reason.slice(0, 200)}`,
      link: `/workflows/runs/${run.id}`,
    });
  } catch (err) {
    core.ctx.log.warn({ err, runId: run.id }, 'review request notification failed');
  }
}

async function requestChoice(core: EngineCore, run: RunRow, choice: { nodeId: string; title: string; question: string }): Promise<void> {
  try {
    const userIds = await reviewersOf(core, run);
    const workflowName = await core.workflowName(run.workflowId);
    await notifyUsers(core.ctx, userIds, {
      kind: 'approval',
      title: sm('notify.workflowChoice', { title: choice.title }),
      body: `${workflowName}: ${choice.question.slice(0, 200)}`,
      link: `/workflows/runs/${run.id}`,
    });
  } catch (err) {
    core.ctx.log.warn({ err, runId: run.id }, 'decision point notification failed');
  }
}
