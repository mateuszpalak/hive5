import {
  DEFAULT_PROVIDER,
  exhaustedLimitWindow,
  LIMIT_PAUSE_PERCENT,
  limitPauseWindow,
  providerLabel,
  RESTART_PAUSE_WINDOW,
  type AgentRunContext,
  type Id,
  type LimitPause,
  type LimitPauseReason,
  type ProviderLimits,
  type RunAgentOptions,
  type RunPlan,
  type RunStatus,
  type TokenUsage,
} from '@hive/contracts';
import type { Hive5CoreClient } from '@hive/hive5-core-client';
import type { Localizable } from '../../../sdk.ts';
import { HttpError, sm } from '../../../sdk.ts';
import type { FlowBudgets } from '../flow-budget.ts';
import { flowHitMessage } from '../flow-budget.ts';
import { getRunLongFlow } from '../decide-and-report.ts';
import { AFTER_RESET_MS, createPause, duePauses, flowPauseWindow, getPause, openPauseOf, pauseNoticeLink, pauseTitleMessage, settlePause, UNKNOWN_RESET_MS } from '../limit-pause.ts';
import { pendingPlanOf, settlePlan } from '../plans.ts';
import * as repo from '../repo.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../runner.ts';
import type { RunTools } from './tools.ts';
import type { AgentDetails } from '../types.ts';

const LIMIT_CHECK_MS = 20_000;
const RESUME_RETRY_MS = 10 * 60_000;

export const FINISHED_STATUSES = new Set<RunStatus>(['succeeded', 'failed', 'cancelled']);

export function limitResumePrompt(provider: string): string {
  return `Your work was paused because the ${providerLabel(provider)} limit of the person whose account you run on reached 95%. Now you can continue: finish the task from where it stopped (check the state of the working directory and what was already done).`;
}

function limitRestartPrompt(prompt: string, provider: string): string {
  return `${prompt}\n\n(Note: the previous attempt at this work was paused at 95% of the ${providerLabel(provider)} limit. Check what was already done in the working directory and finish the task.)`;
}

export const FLOW_BUDGET_RESUME_PROMPT =
  'Your work was paused because the long flow reached its budget (agent decisions nobody has reviewed, runs, share of the limit or time). The person whose limit pays raised the budget: continue the task from where it stopped (check the state of the working directory and what was already done).';

export const RESTART_RESUME_PROMPT =
  'Your work was interrupted by a Hive5 restart (of the server or Hive5 Core). The person you work for asks you to continue: check the state of the working directory and what was already done, and finish the task.';

function restartRestartPrompt(prompt: string): string {
  return `${prompt}\n\n(Note: the previous attempt at this work was interrupted by a Hive5 restart. Check what was already done in the working directory and finish the task.)`;
}

type StoredRun = NonNullable<Awaited<ReturnType<typeof repo.getRun>>>;
type RunOptions = RunAgentOptions & { context: AgentRunContext };
type FinalizeOut = { status: RunStatus; result: string | null; error: string | null; usage: TokenUsage | null; providerSessionId?: string | null; interrupted?: 'restart' };

export interface RunParkingDeps extends Pick<RunManagerDeps, 'ctx' | 'providers' | 'approvals' | 'core' | 'flowBudgets'> {
  live: ReadonlyMap<Id, LiveRun>;
  ios: ReadonlyMap<Id, RunIO>;
  coreRuns: Map<Id, { sessionId: string | null; client: Hive5CoreClient }>;
  deviceRuns: Set<Id>;
  tools: Pick<RunTools, 'forget'>;
  notify(userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }): Promise<void>;
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
  finalize(live: LiveRun, agent: AgentDetails, io: RunIO, out: FinalizeOut, options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }): Promise<void>;
  executeOnServer(live: LiveRun, agent: AgentDetails, options: RunOptions, io: RunIO): Promise<void>;
  executeOnDevice(live: LiveRun, agent: AgentDetails, options: RunOptions, io: RunIO): Promise<void>;
  emitPlan(plan: RunPlan): Promise<void>;
}

async function payerExhausted(d: RunParkingDeps, live: LiveRun, agent: AgentDetails): Promise<string | null> {
  const { ctx, providers } = d;
  const provider = agent.provider || DEFAULT_PROVIDER;
  const limits = (await providers.latestLimits([live.executorUserId], provider, { runId: live.runId }).catch(() => null))?.get(live.executorUserId) ?? null;
  const window = exhaustedLimitWindow(limits);
  if (!window) return null;
  const user = await ctx.identity.getUser(live.executorUserId).catch(() => null);
  const who = live.executorUserId === live.actingUserId ? 'Your limit' : `The executor limit (${user?.name || user?.email || 'another person'})`;
  const at = new Date(window.resetsAt).toLocaleString('en-GB', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `${who} for ${providerLabel(provider)} is used up (${window.label}, resets ${at}). The agent runs on the limit of the person who called it; hand it off to someone with free limit ("Hand off…") or wait for the reset.`;
}

function noteLimits(live: LiveRun, limits: ProviderLimits): void {
  if (live.limitOverride) return;
  const hit = limitPauseWindow(limits);
  if (hit) live.limitHit = hit;
}

async function atStepBoundary(d: RunParkingDeps, live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>): Promise<void> {
  if (!d.ctx.settings.limitPause) return;
  const idle = () => live.limitOverride || live.limitPausing !== null || live.parked || live.finished || live.abort.signal.aborted;
  if (idle()) return;
  let hit = live.limitHit;
  if (!hit && Date.now() - live.limitCheckedAt >= LIMIT_CHECK_MS) {
    live.limitCheckedAt = Date.now();
    const limits = (await d.providers.latestLimits([live.executorUserId], agent.provider || DEFAULT_PROVIDER, { runId: live.runId }).catch(() => null))?.get(live.executorUserId) ?? null;
    hit = limitPauseWindow(limits);
  }
  if (!hit || idle()) return;
  live.limitPausing = hit;
  live.limitHit = null;
  d.ios
    .get(live.runId)
    ?.emit({ type: 'thinking', text: `The ${providerLabel(agent.provider)} limit (${hit.label}) reached ${Math.round(hit.usedPercent)}%; pausing the work after the finished step.` });
  await live.session?.interrupt().catch(() => {});
  await live.execution?.interrupt(`Paused at ${LIMIT_PAUSE_PERCENT}% of the limit`).catch(() => {});
}

async function flowAtStepBoundary(d: RunParkingDeps, live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>): Promise<void> {
  const flows = d.flowBudgets;
  const idle = () => live.noFlow || live.flowChecking || live.flowPausing !== null || live.limitPausing !== null || live.parked || live.finished || live.abort.signal.aborted;
  if (!flows || idle()) return;
  live.flowChecking = true;
  let verdict: Awaited<ReturnType<FlowBudgets['checkRun']>>;
  try {
    verdict = await flows.checkRun(live.runId, { payerId: live.executorUserId, provider: agent.provider || DEFAULT_PROVIDER });
  } catch (err) {
    d.ctx.log.warn({ err, runId: live.runId }, 'checking the flow budget failed');
    return;
  } finally {
    live.flowChecking = false;
  }
  if (verdict === null) {
    live.noFlow = true;
    return;
  }
  if (verdict.kind === 'ok' || live.flowPausing !== null || live.limitPausing !== null || live.parked || live.finished || live.abort.signal.aborted) return;
  if (verdict.kind === 'ended') {
    await live.cancel('The flow was ended at its budget');
    return;
  }
  live.flowPausing = { flowId: verdict.flowId, stop: verdict.stop };
  d.ios.get(live.runId)?.emit({ type: 'thinking', text: 'The flow reached its budget; pausing the work after the finished step.' });
  await live.session?.interrupt().catch(() => {});
  await live.execution?.interrupt('Paused at the flow budget').catch(() => {});
}

async function park(d: RunParkingDeps, live: LiveRun, agent: AgentDetails, io: RunIO, out: { providerSessionId?: string | null }, reason: LimitPauseReason = 'limit'): Promise<void> {
  const { runId } = live;
  const flow = reason === 'flow_budget' ? live.flowPausing : null;
  const hit = reason === 'restart' ? RESTART_PAUSE_WINDOW : flow ? flowPauseWindow(flow.stop) : live.limitPausing!;
  live.limitPausing = null;
  live.flowPausing = null;
  await detachParked(d, live, out);
  const parked: { pause?: LimitPause } = {};
  await io.setStatus('blocked', async (tx) => {
    parked.pause = await createPause(tx, { runId, orgId: agent.orgId, agentId: agent.id, payerId: live.executorUserId, actingUserId: live.actingUserId, window: hit, reason, flow });
  });
  let pause = parked.pause!;
  if (flow) {
    await d.flowBudgets?.markRunParked(flow.flowId, flow.stop, runId).catch((err: unknown) => d.ctx.log.warn({ err, runId }, 'parking the flow failed'));
    const first = flow.stop.hits[0];
    io.emit({ type: 'thinking', text: 'Paused at the flow budget. The work waits for a decision: continue with a larger budget, or end the flow.' });
    await io.flush();
    await emitPause(d, pause);
    for (const userId of new Set([live.executorUserId, live.actingUserId])) {
      await d.notify(userId, { kind: 'approval', title: pauseTitleMessage(pause), body: first ? flowHitMessage(first) : pause.title, link: pauseNoticeLink(pause) });
    }
    return;
  }
  const longFlow = reason === 'limit' ? await getRunLongFlow(d.ctx.db, runId).catch(() => null) : null;
  if (longFlow?.resumeAfterReset) {
    const at = pause.resetsAt ? new Date(new Date(pause.resetsAt).getTime() + AFTER_RESET_MS) : new Date(Date.now() + UNKNOWN_RESET_MS);
    pause = (await settlePause(d.ctx.db, pause.id, 'scheduled', { by: longFlow.enabledBy, resumeAt: at.toISOString() })) ?? pause;
  }
  if (reason === 'restart') {
    io.emit({ type: 'thinking', text: 'Interrupted by a Hive5 restart. The work waits until you resume it ("Continue") or cancel it.' });
    await io.flush();
    await emitPause(d, pause);
    await d.notify(live.actingUserId, { kind: 'approval', title: pauseTitleMessage(pause), body: pause.title, link: pauseNoticeLink(pause) });
    return;
  }
  io.emit({ type: 'thinking', text: `Paused at ${pause.usedPercent}% of the limit (${hit.label}). The work waits for a decision: continue now, hand it off or resume after the limit resets.` });
  await io.flush();
  await emitPause(d, pause);
  const own = live.executorUserId === live.actingUserId;
  const provider = providerLabel(agent.provider);
  for (const userId of new Set([live.actingUserId, live.executorUserId])) {
    await d.notify(userId, {
      kind: 'approval',
      title: sm('notify.pausedAtLimit', { agent: agent.name, percent: pause.usedPercent }),
      body: own
        ? sm('notify.pausedAtLimitOwn', { provider, window: hit.label, title: pause.title })
        : pause.payerName
          ? sm('notify.pausedAtLimitOf', { payer: pause.payerName, provider, window: hit.label, title: pause.title })
          : sm('notify.pausedAtLimitExecutor', { provider, window: hit.label, title: pause.title }),
      link: pauseNoticeLink(pause),
    });
  }
}

async function detachParked(d: RunParkingDeps, live: LiveRun, out: { providerSessionId?: string | null }): Promise<void> {
  const { runId } = live;
  live.parked = true;
  live.session = null;
  live.execution = null;
  if (out.providerSessionId) await repo.updateRun(d.ctx.db, runId, { providerSessionId: out.providerSessionId });
  d.tools.forget(runId);
  d.deviceRuns.delete(runId);
  const core = d.coreRuns.get(runId);
  if (core) {
    d.coreRuns.delete(runId);
    d.core?.unbind(runId);
    if (core.sessionId) void core.client.kill({ sessionId: core.sessionId }).catch(() => {});
  }
  await d.approvals.cancelRun(runId).catch(() => {});
}

async function resumeParked(d: RunParkingDeps, h: { live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO }, prompt: string, note: string): Promise<void> {
  const { ctx } = d;
  const { live, agent, run, io } = h;
  const [row] = await ctx.db<{ providerSessionId: string | null }[]>`SELECT provider_session_id FROM agent_runs WHERE id = ${live.runId}`;
  live.parked = false;
  live.resumeSessionId = row?.providerSessionId ?? null;
  live.executionKey = `${live.runId}:${Date.now().toString(36)}`;
  io.emit({ type: 'thinking', text: note });
  const options = {
    prompt,
    actingUserId: run.actingUserId,
    executorUserId: live.executorUserId,
    context: run.context,
    ...(run.model ? { model: run.model } : {}),
  };
  const exec = run.runner.startsWith('device:') ? d.executeOnDevice(live, agent, options, io) : d.executeOnServer(live, agent, options, io);
  void exec.catch((err: unknown) => ctx.log.error({ err, runId: live.runId }, 'continuing a parked run crashed'));
}

async function cancelPendingPlan(d: RunParkingDeps, runId: Id): Promise<void> {
  const plan = await pendingPlanOf(d.ctx.db, runId).catch(() => null);
  const settled = plan ? await settlePlan(d.ctx.db, plan.id, 'cancelled', { by: null }).catch(() => null) : null;
  if (settled) await d.emitPlan(settled);
}

async function announceRestartPauses(d: RunParkingDeps, pauseIds: readonly Id[]): Promise<void> {
  for (const id of pauseIds) {
    const pause = await getPause(d.ctx.db, id);
    if (!pause) continue;
    await emitPause(d, pause);
    await d.notify(pause.actingUserId, { kind: 'approval', title: pauseTitleMessage(pause), body: pause.title, link: pauseNoticeLink(pause) });
  }
}

async function emitPause(d: RunParkingDeps, pause: LimitPause): Promise<void> {
  const users = { users: [...new Set([pause.actingUserId, pause.payerId])] };
  await d.ctx.bus.emit('agent.limit_pause.changed', { pause }, { audience: pause.chat ? [{ channel: pause.chat.channelId }, users] : users });
}

async function isParked(d: RunParkingDeps, runId: Id): Promise<boolean> {
  const live = d.live.get(runId);
  if (live) return live.parked && !live.finished;
  return (await openPauseOf(d.ctx.db, runId)) !== null || (await pendingPlanOf(d.ctx.db, runId)) !== null;
}

async function continuePaused(d: RunParkingDeps, runId: Id, mode: 'now' | 'reset', reason: LimitPauseReason = 'limit'): Promise<void> {
  const { ctx } = d;
  const h = await d.rehydrate(runId);
  if (!h || h.live.finished || h.run.status !== 'blocked' || h.live.session || h.live.execution) throw new HttpError(409, 'not_paused', sm('runNotPaused'));
  const { live, agent, run } = h;
  const exhausted = await payerExhausted(d, live, agent);
  if (exhausted) throw new HttpError(409, 'limit_exhausted', exhausted);
  const [row] = await ctx.db<{ providerSessionId: string | null }[]>`SELECT provider_session_id FROM agent_runs WHERE id = ${runId}`;
  live.limitOverride = reason === 'limit' && mode === 'now';
  live.limitHit = null;
  live.limitCheckedAt = Date.now();
  const restart = reason === 'restart';
  if (reason === 'flow_budget') {
    live.limitOverride = false;
    const prompt = row?.providerSessionId ? FLOW_BUDGET_RESUME_PROMPT : `${run.prompt}\n\n(Note: ${FLOW_BUDGET_RESUME_PROMPT})`;
    await resumeParked(d, h, prompt, 'Continuing the work with a larger flow budget.');
    return;
  }
  const prompt = row?.providerSessionId
    ? restart
      ? RESTART_RESUME_PROMPT
      : limitResumePrompt(agent.provider)
    : restart
      ? restartRestartPrompt(run.prompt)
      : limitRestartPrompt(run.prompt, agent.provider);
  await resumeParked(d, h, prompt, restart ? 'Continuing the work interrupted by a restart.' : mode === 'now' ? 'Continuing the work on the remaining limit.' : 'The limit reset; resuming the work.');
}

async function endPaused(d: RunParkingDeps, runId: Id, reason: string): Promise<void> {
  const h = await d.rehydrate(runId);
  if (!h || h.live.finished || FINISHED_STATUSES.has(h.run.status)) return;
  h.live.parked = false;
  h.live.cancelReason = reason;
  await d.finalize(h.live, h.agent, h.io, { status: 'cancelled', result: null, error: reason, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
}

async function resumeDuePauses(d: RunParkingDeps): Promise<number> {
  const { ctx } = d;
  let resumed = 0;
  for (const due of await duePauses(ctx.db)) {
    const claimed = await settlePause(ctx.db, due.id, 'resumed', { by: null, from: ['scheduled'] });
    if (!claimed) continue;
    try {
      await continuePaused(d, due.runId, 'reset');
      await emitPause(d, claimed);
      resumed++;
    } catch (err) {
      if (err instanceof HttpError && err.code === 'limit_exhausted') {
        const again = await settlePause(ctx.db, due.id, 'scheduled', { by: null, resumeAt: new Date(Date.now() + RESUME_RETRY_MS).toISOString(), from: ['resumed'] });
        if (again) await emitPause(d, again);
      } else {
        ctx.log.warn({ err, runId: due.runId }, 'resuming a paused run failed');
        const gone = await settlePause(ctx.db, due.id, 'cancelled', { by: null, from: ['resumed'] });
        if (gone) await emitPause(d, gone);
      }
    }
  }
  return resumed;
}

export function createRunParking(d: RunParkingDeps) {
  return {
    payerExhausted: (live: LiveRun, agent: AgentDetails) => payerExhausted(d, live, agent),
    noteLimits,
    atStepBoundary: (live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>) => atStepBoundary(d, live, agent),
    flowAtStepBoundary: (live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>) => flowAtStepBoundary(d, live, agent),
    park: (live: LiveRun, agent: AgentDetails, io: RunIO, out: { providerSessionId?: string | null }, reason?: LimitPauseReason) => park(d, live, agent, io, out, reason),
    detachParked: (live: LiveRun, out: { providerSessionId?: string | null }) => detachParked(d, live, out),
    resumeParked: (h: { live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO }, prompt: string, note: string) => resumeParked(d, h, prompt, note),
    cancelPendingPlan: (runId: Id) => cancelPendingPlan(d, runId),
    announceRestartPauses: (pauseIds: readonly Id[]) => announceRestartPauses(d, pauseIds),
    emitPause: (pause: LimitPause) => emitPause(d, pause),
    isParked: (runId: Id) => isParked(d, runId),
    continuePaused: (runId: Id, mode: 'now' | 'reset', reason?: LimitPauseReason) => continuePaused(d, runId, mode, reason),
    endPaused: (runId: Id, reason: string) => endPaused(d, runId, reason),
    resumeDuePauses: () => resumeDuePauses(d),
  };
}

export type RunParking = ReturnType<typeof createRunParking>;
