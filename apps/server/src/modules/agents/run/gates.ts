import {
  normalizePlan,
  planFirstSupport,
  resolvePlanFirst,
  type AgentPermissionMode,
  type AgentRunContext,
  type Id,
  type RunPlan,
  type RunPlanPhase,
  type RunPlanSource,
  type StopRuleRef,
} from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';
import type { Localizable } from '../../../sdk.ts';
import { HttpError, sm } from '../../../sdk.ts';
import type { ApprovalOutcome } from '../approvals.ts';
import { exitPlanModeText, guardToolsWhilePlanning, PLAN_READ_ONLY_REFUSAL, PLAN_SUBMITTED_MESSAGE, submitPlanTool } from '../plan-tools.ts';
import { channelPlanFirst, createPlan, planNoticeLink } from '../plans.ts';
import { recordRefusal, refusalFor, takeGrant } from '../refuse-and-continue.ts';
import * as repo from '../repo.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../runner.ts';
import type { RunParking } from './parking.ts';
import type { AgentDetails } from '../types.ts';

const uuidOrNull = (v: unknown): Id | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

type StoredRun = NonNullable<Awaited<ReturnType<typeof repo.getRun>>>;
type ApprovalInput = { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown; externalId?: string | null };

export interface RunGatesDeps extends Pick<RunManagerDeps, 'ctx' | 'providers' | 'approvals' | 'rules' | 'stopRules'> {
  parking: Pick<RunParking, 'detachParked' | 'payerExhausted' | 'resumeParked'>;
  notify(userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }): Promise<void>;
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
}

async function planFirstFor(d: RunGatesDeps, agent: AgentDetails, context: AgentRunContext): Promise<boolean> {
  const channelId = uuidOrNull(context.channelId);
  const channelDefault = channelId ? (await channelPlanFirst(d.ctx.db, agent.orgId, channelId).catch(() => null))?.planFirst : null;
  const resolved = resolvePlanFirst({ requested: context.planFirst, channelDefault: channelDefault ?? null, agentDefault: agent.planFirst ?? false });
  if (!resolved.planFirst) return false;
  const support = planFirstSupport((await d.providers.info()).find((p) => p.id === agent.provider));
  if (support.status === 'unsupported') {
    const where = resolved.from === 'channel' ? ' This conversation needs a plan before agents work; turn off "Plan first" in the conversation or choose another agent.' : '';
    throw new HttpError(400, 'plan_first_unsupported', `${support.reason}${where}`);
  }
  return true;
}

function permissionMode(live: LiveRun, otherwise: AgentPermissionMode): AgentPermissionMode {
  return live.planPhase === 'planning' ? 'read_only' : otherwise;
}

function planTools(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, tools: ToolDefinition[]): ToolDefinition[] {
  if (live.planPhase === null) return tools;
  const guarded = guardToolsWhilePlanning(tools, () => live.planPhase === 'planning');
  return [...guarded, submitPlanTool((markdown, source) => submitPlan(d, live, agent, io, markdown, source))];
}

async function submitPlan(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, raw: unknown, source: RunPlanSource): Promise<{ ok: boolean; message: string }> {
  if (live.planPhase !== 'planning') return { ok: false, message: 'The plan of this run is already approved; carry it out.' };
  const markdown = normalizePlan(raw);
  if (!markdown) return { ok: false, message: 'The plan is empty; hand over the full plan in markdown.' };
  const plan = await createPlan(d.ctx.db, { runId: live.runId, orgId: agent.orgId, agentId: agent.id, actingUserId: live.actingUserId, markdown, source });
  live.planSubmitted = plan;
  io.emit({ type: 'thinking', text: `The plan (version ${plan.version}) is waiting for a person to approve it.` });
  return { ok: true, message: PLAN_SUBMITTED_MESSAGE };
}

async function emitPlan(d: RunGatesDeps, plan: RunPlan): Promise<void> {
  const users = { users: [plan.actingUserId] };
  await d.ctx.bus.emit('agent.plan.changed', { plan }, { audience: plan.chat ? [{ channel: plan.chat.channelId }, users] : users });
}

async function parkForPlan(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, out: { providerSessionId?: string | null }): Promise<void> {
  const plan = live.planSubmitted!;
  live.planSubmitted = null;
  live.limitPausing = null;
  await d.parking.detachParked(live, out);
  await io.setStatus('blocked');
  await io.flush();
  await emitPlan(d, plan);
  await d.notify(live.actingUserId, {
    kind: 'approval',
    title: sm('notify.planWaiting', { agent: agent.name }),
    body: sm('notify.planVersion', { version: plan.version, title: plan.title }),
    link: planNoticeLink(plan),
  });
}

async function continuePlan(d: RunGatesDeps, runId: Id, input: { phase: RunPlanPhase; prompt: string }): Promise<void> {
  const h = await d.rehydrate(runId);
  if (!h || h.live.finished || h.run.status !== 'blocked' || h.live.session || h.live.execution) throw new HttpError(409, 'plan_not_waiting', sm('runNotWaitingDecisionAboutPlan'));
  const exhausted = await d.parking.payerExhausted(h.live, h.agent);
  if (exhausted) throw new HttpError(409, 'limit_exhausted', exhausted);
  h.live.planPhase = input.phase;
  await repo.updateRun(d.ctx.db, runId, { planPhase: input.phase });
  await d.parking.resumeParked(h, input.prompt, input.phase === 'approved' ? 'Plan approved; the agent goes on with normal permissions.' : 'The agent is revising the plan (still read-only).');
}

function approvalRequester(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id) {
  const { approvals } = d;
  const { runId } = live;
  return async (input: ApprovalInput): Promise<ApprovalOutcome> => {
    const planning = live.planPhase === 'planning' && input.kind === 'tool';
    if (planning && input.tool === 'ExitPlanMode') return exitPlanMode(d, live, agent, io, input.toolInput);
    const stop = await stopCheck(d, live, agent, input);
    if (planning && !stop.stopRule) return refuseWhilePlanning(io, input);
    if (!stop.stopRule && stop.fullAccess) return { approved: true, status: 'approved', comment: null, decidedBy: null };
    if (!stop.stopRule) {
      const auto = await autoAllow(d, live, agent, io, actingUserId, input);
      if (auto) return auto;
      const granted = await approvedOnce(d, live, agent, io, actingUserId, input);
      if (granted) return granted;
    }
    const refuse = await refusal(d, live, agent, io, { kind: input.kind, stopRule: Boolean(stop.stopRule) });
    live.blocked += 1;
    try {
      return await approvals.request(
        {
          runId,
          agentId: agent.id,
          orgId: agent.orgId,
          actingUserId,
          kind: input.kind,
          title: input.title,
          detail: input.detail,
          tool: input.tool ?? null,
          input: input.toolInput ?? null,
          ...(input.externalId ? { externalId: input.externalId } : {}),
          ...(stop.stopRule ? { stopRule: stop.stopRule } : {}),
        },
        {
          signal: live.abort.signal,
          refuse,
          onCreated: async (approval) => {
            io.emit({ type: 'approval_request', requestId: approval.id, title: approval.title, ...(approval.detail ? { detail: approval.detail } : {}) });
            if (live.blocked === 1) await io.setStatus('blocked');
            await d.notify(actingUserId, { kind: 'approval', title: sm('notify.waitingDecision', { name: agent.name }), body: approval.title, link: `/agents/runs/${runId}` });
          },
        },
      );
    } finally {
      live.blocked -= 1;
      if (live.blocked === 0 && !live.abort.signal.aborted && !live.finished) await io.setStatus('running');
    }
  };
}

async function refusal(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, input: { kind: 'tool' | 'request'; stopRule: boolean; askedAt?: number }) {
  const { ctx } = d;
  return refusalFor(ctx.db, { runId: live.runId, ...input }, async (approval, waitedMs) => {
    await recordRefusal(ctx.db, approval, waitedMs);
    io.emit({
      type: 'thinking',
      text: `Nobody approved "${approval.title.slice(0, 200)}" within ${Math.round(waitedMs / 60_000)} minutes: refused ("refuse after 15 minutes and continue"); the agent looks for another way. "Approve and finish" is on the run page.`,
    });
    await d.notify(approval.actingUserId, { kind: 'agent', title: sm('notify.toolRefused', { name: agent.name }), body: approval.title, link: `/agents/runs/${live.runId}` });
  }).catch((err: unknown) => {
    ctx.log.warn({ err, runId: live.runId }, 'reading the tool approval policy failed: waiting');
    return null;
  });
}

async function approvedOnce(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id, input: ApprovalInput): Promise<ApprovalOutcome | null> {
  if (input.kind !== 'tool' || !input.tool) return null;
  const { db } = d.ctx;
  const grant = await takeGrant(db, live.runId, { tool: input.tool, input: input.toolInput }).catch((err: unknown) => {
    d.ctx.log.warn({ err, runId: live.runId }, 'checking "Approve and finish" failed: asking instead');
    return null;
  });
  if (!grant) return null;
  const decidedBy = grant.finish?.by?.id ?? null;
  const row = await repo.insertApproval(db, {
    runId: live.runId,
    agentId: agent.id,
    orgId: agent.orgId,
    actingUserId,
    kind: 'tool',
    title: input.title,
    detail: input.detail,
    tool: input.tool,
    input: input.toolInput ?? null,
    ...(input.externalId ? { externalId: input.externalId } : {}),
  });
  await repo.decideApprovalRow(db, row.id, { status: 'approved', decidedBy, comment: 'Approve and finish (allowed once)' });
  io.emit({ type: 'thinking', text: `Allowed once by "Approve and finish"${grant.finish?.by?.name ? ` (${grant.finish.by.name})` : ''}: "${input.title.slice(0, 200)}".` });
  return { approved: true, status: 'approved', comment: null, decidedBy };
}

async function exitPlanMode(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, toolInput: unknown): Promise<ApprovalOutcome> {
  const text = exitPlanModeText(toolInput);
  const r = text ? await submitPlan(d, live, agent, io, text, 'exit_plan_mode') : { ok: false, message: 'Give the full plan (markdown) in the `plan` argument or use the submit_plan tool.' };
  return { approved: false, status: 'rejected', comment: r.message, decidedBy: null };
}

function refuseWhilePlanning(io: RunIO, input: { title: string }): ApprovalOutcome {
  io.emit({ type: 'thinking', text: `Plan first: blocked "${input.title.slice(0, 200)}"; until the plan is approved the agent works read-only.` });
  return { approved: false, status: 'rejected', comment: PLAN_READ_ONLY_REFUSAL, decidedBy: null };
}

async function stopCheck(
  d: RunGatesDeps,
  live: LiveRun,
  agent: AgentDetails,
  input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown },
): Promise<{ stopRule: StopRuleRef | null; fullAccess: boolean }> {
  const stopRules = d.stopRules;
  if (!stopRules || input.kind !== 'tool' || !input.tool) return { stopRule: null, fullAccess: false };
  try {
    return await stopRules.check({ runId: live.runId, agentPermissions: agent.permissions, tool: input.tool, toolInput: input.toolInput, title: input.title, detail: input.detail });
  } catch (err) {
    d.ctx.log.warn({ err, runId: live.runId }, 'stop rule check failed: asking instead');
    return { stopRule: null, fullAccess: false };
  }
}

async function autoAllow(d: RunGatesDeps, live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id, input: ApprovalInput): Promise<ApprovalOutcome | null> {
  const rules = d.rules;
  if (!rules || input.kind !== 'tool' || !input.tool) return null;
  const allowed = await rules
    .autoAllow({
      runId: live.runId,
      agentId: agent.id,
      orgId: agent.orgId,
      actingUserId,
      title: input.title,
      detail: input.detail,
      tool: input.tool,
      toolInput: input.toolInput,
      externalId: input.externalId ?? null,
    })
    .catch((err: unknown) => {
      d.ctx.log.warn({ err, runId: live.runId }, 'permission rule check failed: asking instead');
      return null;
    });
  if (!allowed) return null;
  if (allowed.via === 'rule') {
    io.emit({ type: 'approval_auto', requestId: allowed.approval.id, title: allowed.approval.title, ruleId: allowed.rule.id, rule: allowed.rule.label ?? allowed.rule.pattern, via: 'rule' });
  } else {
    io.emit({
      type: 'approval_auto',
      requestId: allowed.approval.id,
      title: allowed.approval.title,
      rule: allowed.reason,
      via: 'autonomy',
      level: allowed.level,
      ...(allowed.source ? { source: allowed.source } : {}),
    });
  }
  return { approved: true, status: 'approved', comment: null, decidedBy: null };
}

export function createRunGates(d: RunGatesDeps) {
  return {
    planFirstFor: (agent: AgentDetails, context: AgentRunContext) => planFirstFor(d, agent, context),
    permissionMode,
    planTools: (live: LiveRun, agent: AgentDetails, io: RunIO, tools: ToolDefinition[]) => planTools(d, live, agent, io, tools),
    submitPlan: (live: LiveRun, agent: AgentDetails, io: RunIO, raw: unknown, source: RunPlanSource) => submitPlan(d, live, agent, io, raw, source),
    emitPlan: (plan: RunPlan) => emitPlan(d, plan),
    parkForPlan: (live: LiveRun, agent: AgentDetails, io: RunIO, out: { providerSessionId?: string | null }) => parkForPlan(d, live, agent, io, out),
    continuePlan: (runId: Id, input: { phase: RunPlanPhase; prompt: string }) => continuePlan(d, runId, input),
    approvalRequester: (live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id) => approvalRequester(d, live, agent, io, actingUserId),
    refusal: (live: LiveRun, agent: AgentDetails, io: RunIO, input: { kind: 'tool' | 'request'; stopRule: boolean; askedAt?: number }) => refusal(d, live, agent, io, input),
  };
}

export type RunGates = ReturnType<typeof createRunGates>;
