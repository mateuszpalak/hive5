import {
  isRunTerminal,
  reviewerNotice,
  parseRunnerTarget,
  type RunRunnerBlockReason,
  PLAN_FIRST_INSTRUCTIONS,
  resolveRunPayer,
  type AgentRunContext,
  type AgentRunEvent,
  type Id,
  type LimitPause,
  type LimitPauseReason,
  type RunPlan,
  type RunPlanPhase,
  type RunAgentOptions,
  type RunStatus,
  isUuid,
} from '@hive/contracts';
import type { Tx } from '../../sdk.ts';
import type { AgentsContext } from './settings.ts';
import { badRequest, HttpError, notFound, sm } from '../../sdk.ts';
import { isUnattendedStart, markStartMode, runnerBlockedError, runQueue } from './runner-choice.ts';
import type { ApprovalCenter } from './approvals.ts';
import type { PermissionRules } from './permission-rules.ts';
import type { StopRules } from './stop-rules.ts';
import { buildGuardSpec, guardSettingsOf, type RunGuardSpec } from './guards.ts';
import { agentOwnerId, deriveProvenance, parseOwnerCommand } from './policy.ts';
import type { RunTokens, RunToolSet } from './run-mcp.ts';

import type { ProvidersServiceImpl } from './providers.ts';
import * as repo from './repo.ts';
import type { Egress } from './egress.ts';
import { createRunGates, type RunGates } from './run/gates.ts';
import { createRunParking, type RunParking } from './run/parking.ts';
import { createRunTools, type RunTools } from './run/tools.ts';
import { openPauseOf, settlePause } from './limit-pause.ts';
import { resolveRunModel } from './run-model.ts';
import type { AgentDetails } from './types.ts';
import { pendingPlanOf } from './plans.ts';
import { checkLongFlowRequest, insertRunLongFlow } from './decide-and-report.ts';
import { bindFinishRun } from './refuse-and-continue.ts';
import type { FlowBudgets } from './flow-budget.ts';
import { resolveRunProject } from './run-project.ts';
import type { ResultReviews } from './reviews.ts';
import type { RunBackendDeps } from './run/backends/backend.ts';
import { claudeImportOf, createDeviceBackend, type AdoptedDeviceRun, type DeviceBackend } from './run/backends/device.ts';
import { createRunFinalize, type RunFinalize } from './run/finalize.ts';
import { promptInput } from './run/prompt-input.ts';
import { createRunRouting, type RunRouting } from './run/routing.ts';
import { createRunInvocation, type RunInvocation } from './run/invocation.ts';
import { LiveRun, withRunModel } from './run/live.ts';

export { LiveRun } from './run/live.ts';
export { transcriptInPrompt } from './run/prompt-input.ts';
export { FLOW_BUDGET_RESUME_PROMPT, limitResumePrompt, RESTART_RESUME_PROMPT } from './run/parking.ts';

const CANCEL_FALLBACK_MS = 15_000;
const CLOSE_WAIT_MS = 10_000;

async function withinCloseWait(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, CLOSE_WAIT_MS)))]);
  clearTimeout(timer);
}

export interface RunIO {
  emit(event: AgentRunEvent): void;
  setStatus(status: RunStatus, alongside?: (tx: Tx) => Promise<void>): Promise<boolean>;
  flush(): Promise<void>;
  seq(): number;
}

export interface RunManagerDeps {
  ctx: AgentsContext;
  providers: ProvidersServiceImpl;
  approvals: ApprovalCenter;
  tokens?: RunTokens | null;
  rules?: PermissionRules | null;
  stopRules?: StopRules | null;
  reviews?: ResultReviews | null;
  egress?: Egress | null;
  flowBudgets?: FlowBudgets | null;
}

export class RunManager {
  readonly #d: RunManagerDeps;
  readonly #live = new Map<Id, LiveRun>();
  readonly #ios = new Map<Id, RunIO>();
  readonly #deviceRuns = new Set<Id>();
  readonly #tools: RunTools;
  readonly #parking: RunParking;
  readonly #gates: RunGates;
  readonly #device: DeviceBackend;
  readonly #finish: RunFinalize;
  readonly #routing: RunRouting;
  readonly #invocation: RunInvocation;
  readonly #cancelFallbacks = new Set<NodeJS.Timeout>();
  #closing = false;

  constructor(deps: RunManagerDeps) {
    this.#d = deps;
    this.#tools = createRunTools({
      ctx: deps.ctx,
      approvals: deps.approvals,
      approvalRequester: (live, agent, io, actingUserId) => this.#gates.approvalRequester(live, agent, io, actingUserId),
      planTools: (live, tools) => this.#gates.planTools(live, tools),
      rehydrate: (runId) => this.#rehydrate(runId),
    });
    this.#parking = createRunParking({
      ...deps,
      live: this.#live,
      ios: this.#ios,
      deviceRuns: this.#deviceRuns,
      tools: this.#tools,
      notify: (userId, n) => this.#finish.notify(userId, n),
      rehydrate: (runId) => this.#rehydrate(runId),
      finalize: (live, agent, io, out, options) => this.#finish.finalize(live, agent, io, out, options),
      execute: (live, agent, options, io) => this.#dispatch(live, agent, options, io),
      emitPlan: (plan) => this.emitPlan(plan),
    });
    this.#gates = createRunGates({
      ...deps,
      parking: this.#parking,
      notify: (userId, n) => this.#finish.notify(userId, n),
      rehydrate: (runId) => this.#rehydrate(runId),
    });
    this.#finish = createRunFinalize({
      ...deps,
      live: this.#live,
      ios: this.#ios,
      deviceRuns: this.#deviceRuns,
      tools: this.#tools,
      gates: this.#gates,
      parking: this.#parking,
    });
    const backendDeps: RunBackendDeps = {
      ...deps,
      gates: this.#gates,
      tools: this.#tools,
      deviceRuns: this.#deviceRuns,
      closing: () => this.#closing,
      finalize: (live, agent, io, out, options) => this.#finish.finalize(live, agent, io, out, options),
      notify: (userId, n) => this.#finish.notify(userId, n),
      rehydrate: (runId) => this.#rehydrate(runId),
      deviceRoute: (agent, options, live, io) => this.#routing.deviceRoute(agent, options, live, io),
      promptInput: (agent, options, workspace, tools, runId) => promptInput(this.#d, agent, options, workspace, tools, runId),
      resumeSession: (agent, options, runner) => this.#routing.resumeSession(agent, options, runner),
      guards: (agent, options) => this.#guards(agent, options),
      drainQueue: (deviceId) => void this.#routing.drainQueues(deviceId),
      startIfDeviceOnline: (runId) => void this.#routing.startIfDeviceOnline(runId),
    };
    this.#device = createDeviceBackend(backendDeps);
    this.#invocation = createRunInvocation({ ctx: deps.ctx, cancel: (runId, reason) => this.cancel(runId, reason) });
    this.#routing = createRunRouting({
      ...deps,
      device: this.#device,
      rehydrate: (runId) => this.#rehydrate(runId),
      finalize: (live, agent, io, out, options) => this.#finish.finalize(live, agent, io, out, options),
      payerExhausted: (live, agent) => this.#parking.payerExhausted(live, agent),
    });
  }

  get(runId: Id): LiveRun | null {
    return this.#live.get(runId) ?? null;
  }

  activeCount(): number {
    return [...this.#live.values()].filter((r) => !r.finished).length;
  }

  async start(agentId: Id, options: RunAgentOptions): Promise<LiveRun> {
    const { ctx } = this.#d;
    if (this.#closing) throw new HttpError(503, 'shutting_down', sm('serverShuttingDown'));
    const stored = await repo.getAgent(ctx.db, agentId);
    if (!stored || stored.archivedAt) throw notFound(sm('agentNotFound'));
    const callerRole = await ctx.auth.assertOrgRole(options.actingUserId, stored.orgId);
    const executorId = resolveRunPayer({ actingUserId: options.actingUserId, executorUserId: options.executorUserId ?? null, context: options.context ?? null }).userId;
    if (executorId !== options.actingUserId) await ctx.auth.assertOrgRole(executorId, stored.orgId);
    const context: AgentRunContext = { ...(options.context ?? {}) };
    delete context.reviewer;
    const earlyKey = options.idempotencyKey?.trim().slice(0, 300);
    if (earlyKey) {
      const existing = await this.#existingRun(agentId, earlyKey);
      if (existing) return existing;
    }
    const reviewerSpec = options.provider || options.model ? null : options.reviewer !== undefined ? options.reviewer : (stored.reviewModels?.[0] ?? null);
    const chosen = reviewerSpec ? await this.#routing.chooseReviewer(stored, reviewerSpec, executorId, context) : null;
    const runModel = await resolveRunModel({
      agent: stored,
      provider: options.provider ?? chosen?.provider,
      model: options.model ?? chosen?.model ?? undefined,
      providers: () => this.#d.providers.info(),
    });
    const agent = withRunModel(stored, { ...runModel, context });
    const reviewer = chosen ? { ...chosen, provider: runModel.provider, model: runModel.model } : null;
    if (reviewer) context.reviewer = reviewer;
    const chatTrigger = await this.#invocation.chatTrigger(context);
    if (chatTrigger?.authorKind === 'user') {
      const command = parseOwnerCommand(chatTrigger.body);
      if (command) return this.#invocation.ownerCommand(agent, { ...options, context }, command, callerRole);
    }
    await this.#invocation.assertInvocation(agent, options.actingUserId, callerRole, context, chatTrigger);
    markStartMode(context, { handedOff: executorId !== options.actingUserId });
    const parent = chatTrigger?.parentRunId ? await repo.getRun(ctx.db, chatTrigger.parentRunId).catch(() => null) : null;
    context.provenance = deriveProvenance({
      agentOwnerId: agentOwnerId(agent),
      actingUserId: options.actingUserId,
      context,
      chatTrigger,
      parentProvenance: parent && parent.orgId === agent.orgId ? (parent.provenance ?? null) : null,
    });
    if (options.runnerTarget?.trim() && !parseRunnerTarget(options.runnerTarget.trim())) throw badRequest(sm('invalidRunnerAllowedServerMyDevice'));
    if (options.runnerTarget?.trim()) context['runnerTarget'] = options.runnerTarget.trim();
    if (options.maxTurns) context['maxTurns'] = options.maxTurns;
    const placed = await this.#routing.placeRun({ payerId: executorId, orgId: agent.orgId, option: options.runnerTarget, context });
    if (placed.kind === 'blocked' && (placed.reason === 'invalid_choice' || placed.reason === 'device_unavailable')) {
      throw badRequest(placed.reason === 'invalid_choice' ? sm('invalidRunnerAllowedServerMyDevice') : sm('noAccessDeviceRemoved'));
    }
    delete context['requestedRunner'];
    if (placed.kind === 'wait' && placed.anyDevice) context['requestedRunner'] = 'my-device';
    const runner = placed.kind === 'blocked' ? (placed.choice ?? 'my-device') : `device:${placed.deviceId}`;
    const blocked = placed.kind === 'blocked' ? placed.reason : null;
    const claudeImport = claudeImportOf(context);
    if (claudeImport && runner !== `device:${claudeImport.deviceId}`) throw badRequest(sm('claudeCodeConversationContinuedOnlyDevice'));
    if (claudeImport && agent.provider !== 'claude') throw badRequest(sm('onlyAgentUsesClaudeContinueClaude'));
    if (context.projectId) {
      const project = await ctx.identity.getProject(context.projectId);
      if (!project || project.orgId !== agent.orgId) throw badRequest(sm('projectDoesNotBelongAgentOrganization'));
    }
    if (context.repoId !== undefined) {
      const chosen = isUuid(context.repoId) ? await ctx.identity.getProjectRepo(context.repoId) : null;
      if (!chosen || chosen.orgId !== agent.orgId) throw badRequest(sm('repositoryNotFoundAgentOrganization'));
      if (context.projectId && context.projectId !== chosen.projectId) throw badRequest(sm('repositoryDoesNotBelongRunProject'));
      if (context.taskId) {
        const task = await ctx.services
          .optional('agentTasks')
          ?.getTask(context.taskId)
          .catch(() => null);
        if (task && task.projectId !== chosen.projectId) throw badRequest(sm('repositoryDoesNotBelongTaskProject'));
      }
      context.projectId ??= chosen.projectId;
    }
    const prompt = options.prompt.trim();
    if (!prompt) throw badRequest(sm('emptyInstruction'));
    const idempotencyKey = options.idempotencyKey?.trim().slice(0, 300) || null;
    if (idempotencyKey) {
      const existing = await this.#existingRun(agentId, idempotencyKey);
      if (existing) return existing;
    }

    delete context['longFlow'];
    delete context['decisionMode'];
    const longFlow = await checkLongFlowRequest(ctx, { request: options.longFlow, orgId: agent.orgId, payerId: executorId, provenanceKind: context.provenance?.kind });
    if (longFlow?.planFirstAtStart) context.planFirst = true;
    delete context.waitForMe;
    if (options.waitForMe === true && runQueue(context) === 'chat' && !isUnattendedStart(context)) context.waitForMe = true;

    const planFirst = await this.#gates.planFirstFor(agent, context);
    if (planFirst) context.planFirst = true;
    else delete context.planFirst;

    const run = await repo.insertRun(ctx.db, {
      agentId,
      orgId: agent.orgId,
      actingUserId: options.actingUserId,
      executorUserId: executorId === options.actingUserId ? null : executorId,
      prompt,
      context,
      provider: runModel.provider,
      model: runModel.model,
      runner,
      runtime: 'device',
      idempotencyKey,
      provenance: context.provenance,
      planPhase: planFirst ? 'planning' : null,
      projectId: await resolveRunProject(ctx, agent.orgId, context),
    });
    if (!run.created) {
      const existing = idempotencyKey ? await this.#existingRun(agentId, idempotencyKey) : null;
      if (existing) return existing;
    }
    if (isUuid(options.approveOnce)) await bindFinishRun(ctx.db, options.approveOnce, { runId: run.id, actingUserId: options.actingUserId });
    if (longFlow && options.longFlow) {
      const flowId = isUuid(options.longFlow.flowId) ? options.longFlow.flowId : run.id;
      await insertRunLongFlow(ctx.db, { runId: run.id, orgId: agent.orgId, flowId, settings: longFlow, enabledBy: options.longFlow.enabledBy });
    }
    const live = new LiveRun({ runId: run.id, agentId, orgId: agent.orgId, actingUserId: options.actingUserId, executorUserId: executorId, provider: runModel.provider, model: runModel.model });
    if (reviewer) live.reviewer = reviewer;
    Object.assign(live, { planPhase: planFirst ? 'planning' : null, readOnly: context.readOnly === true });
    this.#live.set(run.id, live);
    if (options.signal) {
      if (options.signal.aborted) void live.cancel('Cancelled');
      else options.signal.addEventListener('abort', () => void live.cancel('Cancelled'), { once: true });
    }
    await ctx.bus.emit(
      'agent.run.started',
      { runId: run.id, agentId, orgId: agent.orgId, actingUserId: options.actingUserId, ...(executorId !== options.actingUserId ? { executorUserId: executorId } : {}) },
      { audience: { org: agent.orgId } },
    );
    const runOptions = { ...options, prompt, context, provider: runModel.provider, ...(runModel.model ? { model: runModel.model } : {}) };
    void this.#execute(live, agent, runOptions, blocked).catch((err: unknown) => ctx.log.error({ err, runId: run.id }, 'agent run crashed'));
    return live;
  }

  async #existingRun(agentId: Id, key: string): Promise<LiveRun | null> {
    const { ctx } = this.#d;
    const run = await repo.findRunByIdempotencyKey(ctx.db, agentId, key);
    if (!run) return null;
    const live = this.#live.get(run.id);
    if (live) return live;
    const h = await this.#rehydrate(run.id);
    if (!h) return null;
    if (isRunTerminal(h.run.status) && !h.live.finished) {
      h.live.finish({ runId: run.id, status: h.run.status, result: h.run.result ?? null, error: h.run.error ?? null });
    }
    return h.live;
  }

  async emitPlan(plan: RunPlan): Promise<void> {
    return this.#gates.emitPlan(plan);
  }

  async continuePlan(runId: Id, input: { phase: RunPlanPhase; prompt: string }): Promise<void> {
    return this.#gates.continuePlan(runId, input);
  }

  async #guards(agent: AgentDetails, options: { prompt: string; context: AgentRunContext }): Promise<RunGuardSpec> {
    const taskId = options.context.taskId;
    const task = taskId
      ? await this.#d.ctx.services
          .optional('agentTasks')
          ?.getTask(taskId)
          .catch(() => null)
      : null;
    return buildGuardSpec({
      settings: guardSettingsOf(agent.guards),
      context: options.context,
      prompt: options.prompt,
      task: task && task.orgId === agent.orgId ? { number: task.number, title: task.title, description: task.description, status: task.status } : null,
    });
  }

  async cancel(runId: Id, reason?: string): Promise<boolean> {
    if (await this.isParked(runId)) {
      const pause = await openPauseOf(this.#d.ctx.db, runId);
      const settled = pause ? await settlePause(this.#d.ctx.db, pause.id, 'cancelled', { by: null }) : null;
      if (settled) await this.emitPause(settled);
      await this.endPaused(runId, reason ?? 'Cancelled');
      return true;
    }
    let live = this.#live.get(runId);
    if (!live || live.status === 'waiting_for_runner') {
      const h = await this.#rehydrate(runId);
      if (h && h.run.status === 'waiting_for_runner' && h.live.status === 'waiting_for_runner' && !h.live.finished) {
        h.live.cancelledWhileWaiting = true;
        h.live.cancelReason = reason ?? 'Cancelled';
        await this.#finish.finalize(
          h.live,
          h.agent,
          h.io,
          { status: 'cancelled', result: null, error: h.live.cancelReason, usage: null },
          { actingUserId: h.run.actingUserId, context: h.run.context },
        );
        return true;
      }
      live = this.#live.get(runId);
    }
    if (!live || live.finished) return false;
    await live.cancel(reason);
    await this.#d.approvals.cancelRun(runId);
    if (this.#closing && this.#deviceRuns.has(runId)) await this.#finalizeIgnoredCancel(live);
    else this.#scheduleCancelFallback(live);
    return true;
  }

  #scheduleCancelFallback(live: LiveRun): void {
    if (this.#closing) return;
    const timer = setTimeout(() => {
      this.#cancelFallbacks.delete(timer);
      void this.#finalizeIgnoredCancel(live).catch((err: unknown) => this.#d.ctx.log.error({ err, runId: live.runId }, 'finalizing a cancelled run failed'));
    }, CANCEL_FALLBACK_MS);
    timer.unref();
    this.#cancelFallbacks.add(timer);
  }

  async #finalizeIgnoredCancel(live: LiveRun): Promise<void> {
    if (live.finished) return;
    const { db } = this.#d.ctx;
    const io = this.#ios.get(live.runId);
    const run = await repo.getRun(db, live.runId);
    const stored = run ? await repo.getAgent(db, run.agentId) : null;
    if (!run || !stored || !io || live.finished) return;
    live.execution = null;
    await this.#finish.finalize(
      live,
      withRunModel(stored, run),
      io,
      { status: 'cancelled', result: null, error: live.cancelReason ?? 'Cancelled', usage: null },
      { actingUserId: run.actingUserId, context: run.context },
    );
  }

  async close(): Promise<void> {
    this.#closing = true;
    for (const timer of this.#cancelFallbacks) clearTimeout(timer);
    this.#cancelFallbacks.clear();
    await withinCloseWait(this.#device.dispatchesSettled());
    const active = [...this.#live.values()].filter((r) => !r.finished);
    const onDevice = active.filter((r) => this.#deviceRuns.has(r.runId));
    const cancelledOnDevice = onDevice.filter((r) => r.abort.signal.aborted);
    for (const r of onDevice) if (!r.abort.signal.aborted) this.#d.approvals.detachRun(r.runId);
    const waitsForDevice = (r: LiveRun) => r.status === 'waiting_for_runner' && !r.abort.signal.aborted;
    const rest = active.filter((r) => !this.#deviceRuns.has(r.runId) && !r.parked && !waitsForDevice(r));
    await Promise.all([
      ...rest.map((r) => this.cancel(r.runId, r.cancelReason ?? 'The server is shutting down')),
      ...cancelledOnDevice.map((r) => this.#finalizeIgnoredCancel(r).catch((err: unknown) => this.#d.ctx.log.error({ err, runId: r.runId }, 'finalizing a cancelled run failed'))),
    ]);
    await withinCloseWait(Promise.all(rest.map((r) => r.done)));
  }

  async refreshAgentStatus(agentId: Id, input: { runId: Id; finishedTurn?: boolean; reason?: string | null }): Promise<void> {
    return this.#finish.refreshAgentStatus(agentId, input);
  }

  async #execute(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, blocked: RunRunnerBlockReason | null = null): Promise<void> {
    const io = this.#finish.openIO(live, agent);
    this.#ios.set(live.runId, io);
    if (blocked) return this.#block(live, agent, options, io, runnerBlockedError(blocked, runQueue(options.context)));
    if (live.reviewer) {
      const names = Object.fromEntries((await this.#d.providers.info().catch(() => [])).map((p) => [p.id, p.name]));
      io.emit({ type: 'thinking', text: reviewerNotice(live.reviewer, names) });
    }
    const exhausted = await this.#parking.payerExhausted(live, agent);
    if (exhausted) return this.#block(live, agent, options, io, exhausted);
    const first = live.planPhase === 'planning' ? { ...options, prompt: `${options.prompt}\n\n${PLAN_FIRST_INSTRUCTIONS}` } : options;
    return this.#dispatch(live, agent, first, io);
  }

  async #dispatch(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    const run = await repo.getRun(this.#d.ctx.db, live.runId);
    if (run?.runner.startsWith('device:')) return this.#device.execute({ live, agent, options, io });
    return this.#block(live, agent, options, io, runnerBlockedError('server_disabled', runQueue(options.context)));
  }

  async #block(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO, error: string): Promise<void> {
    io.emit({ type: 'error', message: error });
    await this.#finish.finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
  }

  async announceRestartPauses(pauseIds: readonly Id[]): Promise<void> {
    return this.#parking.announceRestartPauses(pauseIds);
  }

  async emitPause(pause: LimitPause): Promise<void> {
    return this.#parking.emitPause(pause);
  }

  async isParked(runId: Id): Promise<boolean> {
    return this.#parking.isParked(runId);
  }

  async continuePaused(runId: Id, mode: 'now' | 'reset', reason: LimitPauseReason = 'limit'): Promise<void> {
    return this.#parking.continuePaused(runId, mode, reason);
  }

  async endPaused(runId: Id, reason: string): Promise<void> {
    return this.#parking.endPaused(runId, reason);
  }

  async resumeDuePauses(): Promise<number> {
    return this.#parking.resumeDuePauses();
  }

  async toolsForRun(runId: Id): Promise<RunToolSet | null> {
    return this.#tools.forRun(runId);
  }

  async keepDeviceRuns(graceMs: number): Promise<Id[]> {
    return this.#device.keepDeviceRuns(graceMs);
  }

  async adoptDeviceRun(input: { deviceId: Id; runId: Id }): Promise<AdoptedDeviceRun | null> {
    return this.#device.adoptDeviceRun(input);
  }

  async #rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: NonNullable<Awaited<ReturnType<typeof repo.getRun>>>; io: RunIO } | null> {
    const { ctx } = this.#d;
    const run = await repo.getRun(ctx.db, runId);
    if (!run) return null;
    const stored = await repo.getAgent(ctx.db, run.agentId);
    if (!stored) return null;
    const agent = withRunModel(stored, run);
    let live = this.#live.get(runId);
    let io = live ? this.#ios.get(runId) : undefined;
    if (!live) {
      live = new LiveRun({ runId, agentId: run.agentId, orgId: run.orgId, actingUserId: run.actingUserId, executorUserId: run.executorUserId ?? null, provider: run.provider, model: run.model });
      live.status = run.status;
      live.startedAt = new Date(run.startedAt).getTime() || Date.now();
      Object.assign(live, { planPhase: run.planPhase ?? null, readOnly: run.context.readOnly === true });
      if (run.context.reviewer) live.reviewer = run.context.reviewer;
      this.#live.set(runId, live);
    }
    if (!io) {
      io = this.#finish.openIO(live, agent, await repo.maxEventSeq(ctx.db, runId));
      this.#ios.set(runId, io);
    }
    return { live, agent, run, io };
  }

  async resume(runId: Id): Promise<boolean> {
    return this.#routing.resume(runId);
  }

  async expireRunnerWaits(now: Date = new Date()): Promise<number> {
    const blocked = await this.#routing.expireRunnerWaits(now);
    await this.#routing.drainQueues();
    return blocked;
  }

  async onDeviceOnline(device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
    return this.#routing.onDeviceOnline(device);
  }

  async steer(runId: Id, text: string, author?: { id: Id; name: string }): Promise<void> {
    const live = this.#live.get(runId);
    if ((live && (live.parked || live.limitPausing)) || (!live && (await this.isParked(runId)))) {
      if (await pendingPlanOf(this.#d.ctx.db, runId)) throw new HttpError(409, 'run_paused', sm('runWaitingDecisionAboutPlanMessage'));
      throw new HttpError(409, 'run_paused', sm('runPausedLimitMessageGoesNext'));
    }
    if (!live?.execution) throw new HttpError(409, 'not_steerable', sm('runCannotSteeredDuringTurnEnded'));
    const io = this.#ios.get(runId);
    io?.emit({ type: 'user_message', text, mode: 'steer', ...(author ? { authorId: author.id, authorName: author.name } : {}) });
    await io?.flush();
    await this.#d.ctx.audit({
      orgId: live.orgId,
      actor: author ? { kind: 'user', id: author.id } : { kind: 'system' },
      action: 'agent.run.steered',
      target: runId,
      data: { text: text.slice(0, 2000) },
    });
    await live.execution.steer(text);
  }
}
