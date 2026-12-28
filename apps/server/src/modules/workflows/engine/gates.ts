import type { Id, JsonObject } from '@hive/contracts';
import { toJson } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { badRequest, conflict, forbidden, notFound, sm } from '../../../sdk.ts';
import { rejectPathExists } from '../executors.ts';
import { approversNeeded, cardSummary, excludedAuthors, gateDeciders, waitingFor, type AgentOpinion, type ChecklistItem, type GateCard } from '../gate-rules.ts';
import { evaluateStored, gateAuthors, gateEnv, levelsOf, memberMaps, pullRequestOfTask, type GateEnv } from '../gates.ts';
import { indexGraph } from '../graph.ts';
import { recordRework } from '../results/recording.ts';
import * as store from '../store.ts';
import type { ApprovalDecisionEntry, RunRow, StepOutcome, StepRow, WorkflowApproval, WorkflowRunView } from '../types.ts';
import { completeLocked } from './complete.ts';
import { clock, now, TERMINAL, type EngineCore } from './core.ts';

export interface GateCardEntry {
  runId: Id;
  nodeId: string;
  title: string;
  workflowName: string;
  card: GateCard;
  pullRequest?: { repo: string; number: number };
}

async function openGate(core: EngineCore, runId: Id, nodeId: string): Promise<{ run: RunRow; step: StepRow; approval: WorkflowApproval }> {
  const run = await store.getRunRow(core.ctx.db, runId);
  if (!run) throw notFound(sm('runNotFound'));
  if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
  const step = (await store.latestSteps(core.ctx.db, run.id)).find((s) => s.nodeId === nodeId);
  if (!step || step.nodeKind !== 'approval') throw notFound(sm('approvalGateNotFound'));
  const approval = await store.getApprovalForStep(core.ctx.db, step.id);
  if (!approval) throw conflict(sm('gateNotWaitingDecision'));
  return { run, step, approval };
}

async function lockGate(tx: Queryable, runId: Id, nodeId: string): Promise<{ run: RunRow; step: StepRow; approval: WorkflowApproval }> {
  const run = await store.getRunRow(tx, runId, { forUpdate: true });
  if (!run) throw notFound(sm('runNotFound'));
  if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
  const step = (await store.latestSteps(tx, run.id)).find((s) => s.nodeId === nodeId);
  if (!step || step.nodeKind !== 'approval') throw notFound(sm('approvalGateNotFound'));
  if (step.status !== 'running' && step.status !== 'blocked') throw conflict(sm('gateNotWaitingDecision'));
  const approval = await store.getApprovalForStep(tx, step.id, { forUpdate: true });
  if (!approval || approval.status !== 'pending') throw conflict(sm('gateNotWaitingDecision'));
  return { run, step, approval };
}

async function closeGate(
  core: EngineCore,
  tx: Queryable,
  ctx: { run: RunRow; step: StepRow; approval: WorkflowApproval; decisions: ApprovalDecisionEntry[]; card: GateCard; checklist: ChecklistItem[] },
  decision: 'approve' | 'reject',
  deciderId: Id,
  comment: string | null,
): Promise<StepOutcome> {
  const at = now();
  await store.updateApproval(tx, ctx.approval.id, {
    status: decision === 'approve' ? 'approved' : 'rejected',
    decisions: ctx.decisions,
    checklist: ctx.checklist,
    card: ctx.card,
    decidedBy: deciderId,
    comment,
    decided: true,
  });
  const user = await core.ctx.identity.getUser(deciderId);
  const output: JsonObject = {
    decision,
    comment,
    decidedBy: deciderId,
    decidedByName: user?.name ?? null,
    decidedAt: at,
    decisions: toJson(ctx.decisions),
    rules: { satisfied: ctx.card.satisfied, ...cardSummary(ctx.card) },
  };
  const verb = decision === 'approve' ? 'Approved' : 'Rejected';
  const logLine = `${verb} by ${user?.name ?? deciderId}${comment ? `: ${comment}` : ''}${decision === 'approve' ? '; the rules card is met' : ''}`;
  if (decision === 'approve') return { status: 'succeeded', output, log: logLine };
  await recordRework(tx, { runId: ctx.run.id, stepId: ctx.step.id, cause: 'gate_rejected' });
  const graph = await core.graphFor(ctx.run.workflowId, ctx.run.workflowVersion);
  const idx = indexGraph(graph);
  const cfg = idx.nodes.get(ctx.step.nodeId)?.config['onReject'];
  const route = cfg === 'fail' ? false : rejectPathExists(idx, ctx.step.nodeId);
  return route ? { status: 'succeeded', output, log: logLine } : { status: 'failed', error: `Rejected${comment ? `: ${comment}` : ''}`, output, log: logLine };
}

async function emitCard(core: EngineCore, run: RunRow, nodeId: string, card: GateCard): Promise<void> {
  await core.ctx.bus.emit('workflow.gate.rules.changed', { runId: run.id, nodeId, card }, { audience: [{ topic: `workflow.run:${run.id}` }, { org: run.orgId }] });
}

export async function approveGate(
  core: EngineCore,
  input: { runId: Id; nodeId: string; decision: 'approve' | 'reject'; comment?: string; actingUserId: Id; checkedCriteria?: string[] },
): Promise<WorkflowRunView> {
  const comment = input.comment?.trim() || null;
  const pre = await openGate(core, input.runId, input.nodeId);
  const env = await gateEnv(core.ctx, core.ctx.db, pre.run, pre.approval, core.ci);
  let emitted: { run: RunRow; card: GateCard } | null = null;
  const decided = await core.track(
    core.locks.run(input.runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const { run, step, approval } = await lockGate(tx, input.runId, input.nodeId);
        const role = env.members.roles.get(input.actingUserId) ?? (await core.ctx.auth.getOrgRole(input.actingUserId, run.orgId));
        if (!role) throw forbidden(sm('noAccessRun'));
        const levels = levelsOf(approval);
        if (!gateDeciders({ approverIds: approval.approverIds, levels, roles: env.members.roles }).has(input.actingUserId)) {
          throw forbidden(sm('notApproverGate'));
        }
        if (approval.decisions.some((d) => d.userId === input.actingUserId)) throw conflict(sm('decisionAlreadyMadeGate'));
        if (input.decision === 'reject' && !comment) throw badRequest(sm('giveReasonRejection'));
        if (input.decision === 'approve') {
          const own = env.authors.filter((a) => a.userId === input.actingUserId);
          if (own.length && excludedAuthors({ levels, authors: env.authors }).has(input.actingUserId)) {
            throw forbidden(sm('cannotApproveOwnWorkGateNeeds'));
          }
          if (approval.requiredArtifacts.length) {
            const have = new Set((await store.listArtifacts(tx, run.id)).map((a) => a.name));
            const missing = approval.requiredArtifacts.filter((n) => !have.has(n));
            if (missing.length) throw badRequest(sm('missingRequiredArtifacts', { artifacts: missing.join(', ') }));
          }
        }
        const at = now();
        const decisions: ApprovalDecisionEntry[] = [...approval.decisions, { userId: input.actingUserId, decision: input.decision, comment, at }];
        const confirm = input.decision === 'approve' ? new Set(input.checkedCriteria ?? approval.checklist.map((c) => c.id)) : new Set<string>();
        const checklist = approval.checklist.map((c) => (!c.checkedBy && confirm.has(c.id) ? { ...c, checkedBy: input.actingUserId, checkedAt: at } : c));
        const freshEnv = { ...env, artifacts: new Set((await store.listArtifacts(tx, run.id)).map((a) => a.name)) };
        const card = evaluateStored(approval, freshEnv, { decisions, checklist });
        if (input.decision === 'reject' || card.satisfied) {
          const final = await closeGate(core, tx, { run, step, approval, decisions, card, checklist }, input.decision, input.actingUserId, comment);
          return { run, step, final, card };
        }
        await store.updateApproval(tx, approval.id, { decisions, checklist, card });
        const needed = approversNeeded(approval);
        const fromApprovers = approval.approverIds.filter((id) => card.countedApproverIds.includes(id)).length;
        const upd = await store.updateStep(tx, step.id, {
          appendLog: `[${clock()}] Approval (${Math.min(fromApprovers, needed)}/${needed})${comment ? `: ${comment}` : ''}; waiting for: ${waitingFor(card).join(', ')}\n`,
        });
        return { run, step: upd, final: null as StepOutcome | null, card };
      });
      if (res.final) await completeLocked(core, res.step.id, res.final);
      else await core.emit(res.run, { steps: [res.step], run: false });
      emitted = { run: res.run, card: res.card };
      return res;
    }),
  );
  if (emitted) await emitCard(core, (emitted as { run: RunRow }).run, input.nodeId, (emitted as { card: GateCard }).card);
  await core.toOrg(decided.run.orgId, 'workflow.approval.decided', { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId });
  await core.ctx.bus.emit(
    'workflow.approval.decided',
    { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId, ...(comment ? { comment } : {}) },
    { audience: { topic: `workflow.run:${input.runId}` } },
  );
  await core.ctx.audit({
    orgId: decided.run.orgId,
    actor: { kind: 'user', id: input.actingUserId },
    action: `workflow.approval.${input.decision}`,
    target: input.runId,
    data: { nodeId: input.nodeId, ...(comment ? { comment } : {}), rulesSatisfied: decided.card.satisfied },
  });
  return (await core.view(input.runId))!;
}

export async function decideGateAsAgent(
  core: EngineCore,
  input: { runId: Id; nodeId: string; agentId: Id; decision: 'approve' | 'reject'; comment?: string; onBehalfOfOwner?: boolean },
): Promise<WorkflowRunView> {
  const comment = input.comment?.trim() || null;
  const pre = await openGate(core, input.runId, input.nodeId);
  await core.assertModuleOn(pre.run.orgId);
  const agent = await core.ctx.services
    .optional('agents')
    ?.getAgent(input.agentId)
    .catch(() => null);
  if (!agent || agent.orgId !== pre.run.orgId) throw notFound(sm('agentNotFound'));
  const ownerId = input.onBehalfOfOwner === false ? null : (agent.ownerId ?? agent.authorId ?? null);
  const env = await gateEnv(core.ctx, core.ctx.db, pre.run, pre.approval, core.ci);
  const res = await core.track(
    core.locks.run(input.runId, async () => {
      const out = await core.ctx.db.begin(async (tx) => {
        const { run, step, approval } = await lockGate(tx, input.runId, input.nodeId);
        const opinion: AgentOpinion = { agentId: agent.id, agentName: agent.name, ownerId, decision: input.decision, comment, at: now() };
        const agentOpinions = [...approval.agentOpinions.filter((o) => o.agentId !== agent.id), opinion];
        const card = evaluateStored(approval, env, { agentOpinions });
        await store.updateApproval(tx, approval.id, { agentOpinions, card });
        const owner = ownerId ? (env.members.names.get(ownerId) ?? 'the owner') : null;
        const upd = await store.updateStep(tx, step.id, {
          appendLog: `[${clock()}] Agent ${agent.name} ${input.decision === 'approve' ? 'approved' : 'rejected'}${comment ? `: ${comment}` : ''}; this is an opinion, not human approval${owner ? ` (on behalf of the owner: ${owner})` : ''}\n`,
        });
        return { run, step: upd, card };
      });
      await core.emit(out.run, { steps: [out.step], run: false });
      return out;
    }),
  );
  await emitCard(core, res.run, input.nodeId, res.card);
  await core.ctx.audit({
    orgId: res.run.orgId,
    actor: { kind: 'agent', id: agent.id },
    action: `workflow.approval.agent_${input.decision}`,
    target: input.runId,
    data: { nodeId: input.nodeId, ownerId, counted: false, ...(comment ? { comment } : {}) },
  });
  return (await core.view(input.runId))!;
}

export async function setGateCriterion(core: EngineCore, input: { runId: Id; nodeId: string; itemId: string; checked: boolean; actingUserId: Id }): Promise<WorkflowRunView> {
  const pre = await openGate(core, input.runId, input.nodeId);
  const env = await gateEnv(core.ctx, core.ctx.db, pre.run, pre.approval, core.ci);
  await gateChange(core, input.runId, input.nodeId, env, (approval) => {
    if (!gateDeciders({ approverIds: approval.approverIds, levels: levelsOf(approval), roles: env.members.roles }).has(input.actingUserId)) {
      throw forbidden(sm('criteriaConfirmedApproverGate'));
    }
    if (!approval.checklist.some((c) => c.id === input.itemId)) throw notFound(sm('criterionNotFound'));
    const at = now();
    return {
      checklist: approval.checklist.map((c) =>
        c.id === input.itemId ? (input.checked ? { ...c, checkedBy: c.checkedBy ?? input.actingUserId, checkedAt: c.checkedAt ?? at } : { ...c, checkedBy: null, checkedAt: null }) : c,
      ),
    };
  });
  return (await core.view(input.runId))!;
}

export async function refreshGate(core: EngineCore, input: { runId: Id; nodeId: string; freshCi?: boolean }): Promise<WorkflowRunView> {
  const pre = await openGate(core, input.runId, input.nodeId);
  if (pre.approval.status === 'pending') {
    const env = await gateEnv(core.ctx, core.ctx.db, pre.run, pre.approval, core.ci, { freshCi: input.freshCi ?? false });
    await gateChange(core, input.runId, input.nodeId, env, () => ({})).catch((err: unknown) => {
      if (!(err instanceof Error && /is not waiting for a decision|already finished/.test(err.message))) throw err;
    });
  }
  return (await core.view(input.runId))!;
}

export async function refreshGateById(core: EngineCore, approvalId: Id): Promise<void> {
  const approval = await store.getApproval(core.ctx.db, approvalId);
  if (!approval || approval.status !== 'pending') return;
  const run = await store.getRunRow(core.ctx.db, approval.runId);
  if (!run) return;
  const env = await gateEnv(core.ctx, core.ctx.db, run, approval, core.ci);
  const card = evaluateStored(approval, env);
  await store.updateApproval(core.ctx.db, approval.id, { card });
  await emitCard(core, run, approval.nodeId, card);
}

async function gateChange(core: EngineCore, runId: Id, nodeId: string, env: GateEnv, change: (approval: WorkflowApproval) => { checklist?: ChecklistItem[] }): Promise<void> {
  let emitted: { run: RunRow; card: GateCard; changed: boolean } | null = null;
  await core.track(
    core.locks.run(runId, async () => {
      const res = await core.ctx.db.begin(async (tx) => {
        const { run, step, approval } = await lockGate(tx, runId, nodeId);
        const patch = change(approval);
        const checklist = patch.checklist ?? approval.checklist;
        const freshEnv = { ...env, artifacts: new Set((await store.listArtifacts(tx, run.id)).map((a) => a.name)) };
        const card = evaluateStored(approval, freshEnv, { checklist });
        const changed = JSON.stringify(card.requirements) !== JSON.stringify(approval.card?.requirements ?? null);
        const lastApprover = [...approval.decisions].reverse().find((d) => d.decision === 'approve' && card.countedApproverIds.includes(d.userId));
        if (card.satisfied && lastApprover) {
          const final = await closeGate(core, tx, { run, step, approval, decisions: approval.decisions, card, checklist }, 'approve', lastApprover.userId, lastApprover.comment);
          return { run, step, final, card, changed: true };
        }
        await store.updateApproval(tx, approval.id, { checklist, card });
        return { run, step, final: null as StepOutcome | null, card, changed };
      });
      if (res.final) await completeLocked(core, res.step.id, res.final);
      emitted = { run: res.run, card: res.card, changed: res.changed };
    }),
  );
  const e = emitted as { run: RunRow; card: GateCard; changed: boolean } | null;
  if (e?.changed) await emitCard(core, e.run, nodeId, e.card);
}

export async function pollCiGates(core: EngineCore): Promise<number> {
  if (core.closed) return 0;
  let n = 0;
  for (const g of await store.listPendingCiApprovals(core.ctx.db)) {
    const approval = await store.getApproval(core.ctx.db, g.id);
    const run = approval ? await store.getRunRow(core.ctx.db, approval.runId) : null;
    if (!approval || !run || TERMINAL.has(run.status)) continue;
    try {
      await refreshGate(core, { runId: run.id, nodeId: approval.nodeId, freshCi: true });
      n++;
    } catch (err) {
      core.ctx.log.warn({ err, runId: run.id, nodeId: approval.nodeId }, 'gate CI re-check failed');
    }
  }
  return n;
}

export function startGatePolling(core: EngineCore, intervalMs: number): void {
  if (core.gateTimer || intervalMs <= 0) return;
  core.gateTimer = setInterval(() => void core.track(pollCiGates(core)).catch(() => {}), intervalMs);
  core.gateTimer.unref?.();
}

export async function gateAccess(core: EngineCore, approval: WorkflowApproval, run: RunRow, userId: Id): Promise<{ canDecide: boolean; canApprove: boolean; reason: string | null }> {
  if (approval.status !== 'pending') return { canDecide: false, canApprove: false, reason: null };
  const [members, authors] = await Promise.all([memberMaps(core.ctx, run.orgId), gateAuthors(core.ctx, run)]);
  const levels = levelsOf(approval);
  if (!gateDeciders({ approverIds: approval.approverIds, levels, roles: members.roles }).has(userId)) {
    return { canDecide: false, canApprove: false, reason: 'You are not an approver of this gate.' };
  }
  if (approval.decisions.some((d) => d.userId === userId)) return { canDecide: false, canApprove: false, reason: 'Your decision is already recorded.' };
  if (excludedAuthors({ levels, authors }).has(userId)) {
    const why = authors.filter((a) => a.userId === userId).map((a) => (a.reason === 'starter' ? 'you started this run' : 'you are assigned to the task'));
    return { canDecide: true, canApprove: false, reason: `You cannot approve your own work (${why.join(', ')}); the gate needs an independent review. You can reject it.` };
  }
  return { canDecide: true, canApprove: true, reason: null };
}

export async function gateCardsForTask(core: EngineCore, orgId: Id, taskId: Id): Promise<GateCardEntry[]> {
  const gates = await store.listPendingApprovals(core.ctx.db, orgId, { all: true, taskId });
  const out: GateCardEntry[] = gates
    .filter((g) => g.card)
    .map((g) => ({
      runId: g.runId,
      nodeId: g.nodeId,
      title: g.title,
      workflowName: g.workflowName,
      card: g.card!,
      ...(g.ciTarget?.pullNumber && g.ciTarget.repo ? { pullRequest: { repo: g.ciTarget.repo, number: g.ciTarget.pullNumber } } : {}),
    }));
  const task = await core.ctx.services
    .optional('tasks')
    ?.getTask(taskId)
    .catch(() => null);
  const pr = task && task.orgId === orgId ? pullRequestOfTask(task) : null;
  if (pr) {
    for (const g of await gateCardsForPullRequest(core, orgId, pr.repo, pr.number)) {
      if (!out.some((x) => x.runId === g.runId && x.nodeId === g.nodeId)) out.push(g);
    }
  }
  return out;
}

export async function gateCardsForPullRequest(core: EngineCore, orgId: Id, repo: string, number: number): Promise<GateCardEntry[]> {
  const gates = await store.listPendingApprovals(core.ctx.db, orgId, { all: true });
  return gates
    .filter((g) => g.card && g.ciTarget?.pullNumber === number && (g.ciTarget.repo ?? '').toLowerCase() === repo.toLowerCase())
    .map((g) => ({ runId: g.runId, nodeId: g.nodeId, title: g.title, workflowName: g.workflowName, card: g.card!, pullRequest: { repo: g.ciTarget!.repo!, number } }));
}
