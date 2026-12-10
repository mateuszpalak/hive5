import { randomUUID } from 'node:crypto';
import {
  agentReplyStyleOf,
  agentRunSandbox,
  type AgentRunSandbox,
  canUseOwnerCommands,
  BACKGROUND_RUN_MS,
  limitPauseWindow,
  chooseReviewer,
  reviewerNotice,
  type ReviewerCandidate,
  type ReviewerChoice,
  type ReviewerSkip,
  type ReviewerSpec,
  parseRunnerTarget,
  RUN_WAITING_HASH,
  resumeWindowEndsAt,
  resolveRunRunner,
  type RunRunnerBlockReason,
  type RunRunnerResolution,
  PLAN_FIRST_INSTRUCTIONS,
  resolveRepoRoute,
  resolveRunPayer,
  roleAtLeast,
  type OrgRole,
  type AgentRunContext,
  type AgentRunEvent,
  type AgentRunHandle,
  type AgentRunResult,
  type Id,
  type FlowBudgetStop,
  type LimitPause,
  type LimitPauseReason,
  type LimitPauseWindow,
  type RunPlan,
  type RunPlanPhase,
  type MemoryItem,
  type Project,
  type ProjectRepo,
  type RunAgentOptions,
  type RunnerExecution,
  type RunnerJob,
  type RunStatus,
  type TokenUsage,
} from '@hive/contracts';
import type { Hive5CoreClient } from '@hive/hive5-core-client';
import type { ProviderSession, ToolDefinition } from '@hive/plugin-sdk';
import type { Localizable, ModuleContext, Tx } from '../../sdk.ts';
import { agentServerMode, badRequest, HttpError, notFound, sm, renderLocalizable } from '../../sdk.ts';
import { ActivityTracker, type ActivityEvent } from './activity.ts';
import { isUnattendedStart, markStartMode, runnerBlockedError, runnerChoice, runQueue } from './runner-choice.ts';
import type { ApprovalCenter } from './approvals.ts';
import type { PermissionRules } from './permission-rules.ts';
import type { StopRules } from './stop-rules.ts';
import { buildGuardSpec, guardSettingsOf, type RunGuardSpec } from './guards.ts';
import {
  agentOwnerId,
  capabilitiesFor,
  decideInvocation,
  deriveProvenance,
  invocationPolicyOf,
  OWNER_COMMAND_HELP,
  parseOwnerCommand,
  refusalMessage,
  type OwnerCommand,
  type RunCapabilities,
} from './policy.ts';
import { UsageRecorder, type TurnUsageInput } from './usage.ts';
import type { AgentRuntimeMode, CoreBridge } from './core-bridge.ts';
import type { RunTokens, RunToolSet } from './run-mcp.ts';

import { replyLanguageOf, type PromptInput } from './prompt.ts';
import type { ProvidersServiceImpl } from './providers.ts';
import * as repo from './repo.ts';
import { runParticipants } from './access.ts';
import type { Egress } from './egress.ts';
import { coreIsolationConfig } from './sandbox-policy.ts';
import { aggregateStatus } from './status.ts';
import { createRunGates, type RunGates } from './run/gates.ts';
import { createRunParking, FINISHED_STATUSES, type RunParking } from './run/parking.ts';
import { createRunTools, type RunTools } from './run/tools.ts';
import { listOpenQuestions, MAX_OPEN_QUESTIONS, openQuestionsText } from './open-questions.ts';
import { isPendingSuggestion, replyStylePerson } from './learning.ts';
import { openPauseOf, pauseLink, settlePause } from './limit-pause.ts';
import { resolveRunModel } from './run-model.ts';
import { RUNNER_SERVER, type AgentDetails } from './types.ts';
import { pendingPlanOf } from './plans.ts';
import { checkLongFlowRequest, getRunLongFlow, insertRunLongFlow } from './decide-and-report.ts';
import { bindFinishRun } from './refuse-and-continue.ts';
import type { FlowBudgets } from './flow-budget.ts';
import type { WorkspaceInfo, WorkspaceManager } from './workspace.ts';
import { askForRepo, isUuid, planRunRepo, type RunRepoPlan } from './repo-routing.ts';
import { resolveRunProject } from './run-project.ts';
import type { ResultReviews } from './reviews.ts';
import { chooseServerBackend, type BackendChoice, type RunBackend, type RunBackendDeps, type RunBackendKind } from './run/backends/backend.ts';
import { createCoreBackend, type CoreBackend } from './run/backends/core.ts';
import { claudeImportOf, createDeviceBackend, type AdoptedDeviceRun, type DeviceBackend } from './run/backends/device.ts';
import { createSdkBackend } from './run/backends/sdk.ts';

const KEEP_FINISHED_MS = 10 * 60_000;

export { coreSupportsProvider } from './run/backends/backend.ts';
export { FLOW_BUDGET_RESUME_PROMPT, LIMIT_RESUME_PROMPT, providerLabel, RESTART_RESUME_PROMPT } from './run/parking.ts';

function withRunModel(agent: AgentDetails, run: { provider: string; model: string | null }): AgentDetails {
  if (agent.provider === run.provider && (run.model === null || agent.model === run.model)) return agent;
  return { ...agent, provider: run.provider || agent.provider, model: run.model ?? (agent.provider === run.provider ? agent.model : '') };
}

export class LiveRun implements AgentRunHandle {
  readonly runId: Id;
  readonly agentId: Id;
  readonly orgId: Id;
  readonly actingUserId: Id;
  readonly executorUserId: Id;
  readonly provider?: string;
  readonly model?: string | null;
  reviewer?: ReviewerChoice;
  readonly abort = new AbortController();
  readonly done: Promise<AgentRunResult>;
  readonly #buffer: AgentRunEvent[] = [];
  readonly #listeners = new Set<(e: AgentRunEvent) => void>();
  readonly #waiters = new Set<() => void>();
  #finished = false;
  #resolve!: (r: AgentRunResult) => void;
  status: RunStatus = 'queued';
  startedAt = Date.now();
  blocked = 0;
  session: ProviderSession | null = null;
  execution: RunnerExecution | null = null;
  cancelReason: string | null = null;
  limitHit: LimitPauseWindow | null = null;
  limitPausing: LimitPauseWindow | null = null;
  parked = false;
  limitOverride = false;
  limitCheckedAt = 0;
  flowPausing: { flowId: Id; stop: FlowBudgetStop } | null = null;
  flowChecking = false;
  noFlow = false;
  resumeSessionId: string | null = null;
  executionKey: string | null = null;
  planPhase: RunPlanPhase | null = null;
  planSubmitted: RunPlan | null = null;

  constructor(input: { runId: Id; agentId: Id; orgId: Id; actingUserId: Id; executorUserId?: Id | null; provider?: string; model?: string | null }) {
    this.runId = input.runId;
    if (input.provider !== undefined) this.provider = input.provider;
    if (input.model !== undefined) this.model = input.model;
    this.agentId = input.agentId;
    this.orgId = input.orgId;
    this.actingUserId = input.actingUserId;
    this.executorUserId = input.executorUserId ?? input.actingUserId;
    this.done = new Promise((resolve) => (this.#resolve = resolve));
  }

  get finished(): boolean {
    return this.#finished;
  }

  push(event: AgentRunEvent): void {
    this.#buffer.push(event);
    for (const l of this.#listeners) {
      try {
        l(event);
      } catch {}
    }
    this.#wakeAll();
  }

  #wakeAll(): void {
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const w of waiters) w();
  }

  finish(result: AgentRunResult): void {
    this.#finished = true;
    this.status = result.status;
    this.#wakeAll();
    this.#resolve(result);
  }

  onEvent(listener: (event: AgentRunEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get events(): AsyncIterable<AgentRunEvent> {
    return { [Symbol.asyncIterator]: () => this.#replay() };
  }

  async *#replay(): AsyncGenerator<AgentRunEvent> {
    let i = 0;
    while (true) {
      while (i < this.#buffer.length) yield this.#buffer[i++]!;
      if (this.#finished) return;
      await new Promise<void>((resolve) => this.#waiters.add(resolve));
    }
  }

  async cancel(reason?: string): Promise<void> {
    if (this.#finished) return;
    this.cancelReason = reason ?? 'Cancelled';
    this.abort.abort();
    await this.session?.interrupt().catch(() => {});
    await this.execution?.interrupt(this.cancelReason).catch(() => {});
  }
}

export function transcriptInPrompt(prompt: string, context: AgentRunContext): AgentRunContext {
  const t = context.transcript?.trim();
  if (!t) return context;
  const probe = t.slice(0, 200);
  if (!prompt.includes(probe)) return context;
  const { transcript: _t, ...rest } = context;
  return rest;
}

export interface RunIO {
  emit(event: AgentRunEvent): void;
  setStatus(status: RunStatus, alongside?: (tx: Tx) => Promise<void>): Promise<void>;
  flush(): Promise<void>;
  seq(): number;
}

export interface RunManagerDeps {
  ctx: ModuleContext;
  providers: ProvidersServiceImpl;
  approvals: ApprovalCenter;
  workspaces: WorkspaceManager;
  core?: CoreBridge | null;
  runtime?: AgentRuntimeMode;
  tokens?: RunTokens | null;
  rules?: PermissionRules | null;
  stopRules?: StopRules | null;
  reviews?: ResultReviews | null;
  egress?: Egress | null;
  flowBudgets?: FlowBudgets | null;
}

interface ChatTrigger {
  messageId: Id;
  authorKind: 'user' | 'agent' | 'system';
  authorId: Id | null;
  body: string;
  parentRunId: Id | null;
}

const uuidOrNull = (v: unknown): Id | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

export class RunManager {
  readonly #d: RunManagerDeps;
  readonly #live = new Map<Id, LiveRun>();
  readonly #ios = new Map<Id, RunIO>();
  readonly #statusLocks = new Map<Id, Promise<unknown>>();
  readonly #coreRuns = new Map<Id, { sessionId: string | null; client: Hive5CoreClient }>();
  readonly #deviceRuns = new Set<Id>();
  readonly #tools: RunTools;
  readonly #parking: RunParking;
  readonly #gates: RunGates;
  readonly #core: CoreBackend;
  readonly #device: DeviceBackend;
  readonly #backends: Record<RunBackendKind, RunBackend>;
  readonly #usage: UsageRecorder;
  readonly #usageMeta = new Map<Id, Promise<{ input: TurnUsageInput; audience: Id[] } | null>>();
  readonly #activity = new Map<Id, { tracker: ActivityTracker; chain: Promise<void> }>();
  #closing = false;

  constructor(deps: RunManagerDeps) {
    this.#d = deps;
    this.#usage = new UsageRecorder(deps.ctx);
    this.#tools = createRunTools({
      ctx: deps.ctx,
      approvalRequester: (live, agent, io, actingUserId) => this.#gates.approvalRequester(live, agent, io, actingUserId),
      planTools: (live, agent, io, tools) => this.#gates.planTools(live, agent, io, tools),
      rehydrate: (runId) => this.#rehydrate(runId),
    });
    this.#parking = createRunParking({
      ...deps,
      live: this.#live,
      ios: this.#ios,
      coreRuns: this.#coreRuns,
      deviceRuns: this.#deviceRuns,
      tools: this.#tools,
      notify: (userId, n) => this.#notify(userId, n),
      rehydrate: (runId) => this.#rehydrate(runId),
      finalize: (live, agent, io, out, options) => this.#finalize(live, agent, io, out, options),
      executeOnServer: (live, agent, options, io) => this.#executeOnServer(live, agent, options, io),
      executeOnDevice: (live, agent, options, io) => this.#run({ kind: 'device', client: null }, live, agent, options, io),
      emitPlan: (plan) => this.emitPlan(plan),
    });
    this.#gates = createRunGates({
      ...deps,
      parking: this.#parking,
      notify: (userId, n) => this.#notify(userId, n),
      rehydrate: (runId) => this.#rehydrate(runId),
    });
    const backendDeps: RunBackendDeps = {
      ...deps,
      gates: this.#gates,
      tools: this.#tools,
      coreRuns: this.#coreRuns,
      deviceRuns: this.#deviceRuns,
      setCwd: (runId, cwd) => this.#activity.get(runId)?.tracker.setCwd(cwd),
      finalize: (live, agent, io, out, options) => this.#finalize(live, agent, io, out, options),
      notify: (userId, n) => this.#notify(userId, n),
      rehydrate: (runId) => this.#rehydrate(runId),
      workspace: (agent, options, opts) => this.#workspace(agent, options, opts),
      deviceRoute: (agent, options, live, io) => this.#deviceRoute(agent, options, live, io),
      promptInput: (agent, options, workspace, skills, tools, runId) => this.#promptInput(agent, options, workspace, skills, tools, runId),
      resumeSession: (agent, options, runner) => this.#resumeSession(agent, options, runner),
      guards: (agent, options) => this.#guards(agent, options),
    };
    this.#core = createCoreBackend(backendDeps);
    this.#device = createDeviceBackend(backendDeps);
    this.#backends = { sdk: createSdkBackend(backendDeps), core: this.#core, device: this.#device };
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
    const chosen = reviewerSpec ? await this.#chooseReviewer(stored, reviewerSpec, executorId, options, context) : null;
    const runModel = await resolveRunModel({
      agent: stored,
      provider: options.provider ?? chosen?.provider,
      model: options.model ?? chosen?.model ?? undefined,
      providers: () => this.#d.providers.info(),
    });
    const agent = withRunModel(stored, runModel);
    const reviewer = chosen ? { ...chosen, provider: runModel.provider, model: runModel.model } : null;
    if (reviewer) context.reviewer = reviewer;
    const chatTrigger = await this.#chatTrigger(context);
    if (chatTrigger?.authorKind === 'user') {
      const command = parseOwnerCommand(chatTrigger.body);
      if (command) return this.#ownerCommand(agent, { ...options, context }, command, callerRole);
    }
    await this.#assertInvocation(agent, options.actingUserId, callerRole, context, chatTrigger);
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
    const placed = await this.#placeRun({ payerId: executorId, orgId: agent.orgId, agent, option: options.runnerTarget, context });
    if (placed.kind === 'blocked' && (placed.reason === 'invalid_choice' || placed.reason === 'device_unavailable')) {
      throw badRequest(placed.reason === 'invalid_choice' ? sm('invalidRunnerAllowedServerMyDevice') : sm('noAccessDeviceRemoved'));
    }
    delete context['requestedRunner'];
    if (placed.kind === 'wait' && placed.anyDevice) context['requestedRunner'] = 'my-device';
    const runner = placed.kind === 'server' ? RUNNER_SERVER : placed.kind === 'blocked' ? (placed.choice ?? 'my-device') : `device:${placed.deviceId}`;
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
          .optional('tasks')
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

    const runtime: 'sdk' | 'core' | 'device' = runner !== RUNNER_SERVER ? 'device' : options.cwd ? 'sdk' : (await this.serverRuntime()) === 'sdk' ? 'sdk' : 'core';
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
      runtime,
      idempotencyKey,
      provenance: context.provenance,
      planPhase: planFirst ? 'planning' : null,
      projectId: await resolveRunProject(ctx, agent.orgId, context),
    });
    if (!run.created) {
      const existing = idempotencyKey ? await this.#existingRun(agentId, idempotencyKey) : null;
      if (existing) return existing;
    }
    if (options.approveOnce && isUuid(options.approveOnce)) await bindFinishRun(ctx.db, options.approveOnce, { runId: run.id, actingUserId: options.actingUserId });
    if (longFlow && options.longFlow) {
      const flowId = options.longFlow.flowId && isUuid(options.longFlow.flowId) ? options.longFlow.flowId : run.id;
      await insertRunLongFlow(ctx.db, { runId: run.id, orgId: agent.orgId, flowId, settings: longFlow, enabledBy: options.longFlow.enabledBy });
    }
    const live = new LiveRun({ runId: run.id, agentId, orgId: agent.orgId, actingUserId: options.actingUserId, executorUserId: executorId, provider: runModel.provider, model: runModel.model });
    if (reviewer) live.reviewer = reviewer;
    live.planPhase = planFirst ? 'planning' : null;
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

  get serverAgents(): boolean {
    return this.#d.ctx.config.modules.legacyServerRuntime;
  }

  async #placeRun(input: {
    payerId: Id;
    orgId: Id;
    agent: Pick<AgentDetails, 'runnerTarget'>;
    option: string | null | undefined;
    context: AgentRunContext;
  }): Promise<RunRunnerResolution & { choice: string | null }> {
    const runners = this.#d.ctx.services.optional('runners');
    const devices = runners?.runRunnerDevices ? await runners.runRunnerDevices(input.payerId, input.orgId) : [];
    const preferredDeviceId = runners?.preferredDeviceOf ? await runners.preferredDeviceOf(input.payerId, input.orgId) : null;
    const serverMode = this.serverAgents;
    const unattended = isUnattendedStart(input.context);
    if (unattended && serverMode && !input.option?.trim()) return { kind: 'server', pick: 'server_mode', choice: null };
    const carried = typeof input.context['runnerTarget'] === 'string' ? input.context['runnerTarget'] : null;
    const choice = runnerChoice({
      option: input.option,
      context: input.option?.trim() ? null : carried,
      agent: input.agent.runnerTarget,
      ownDeviceIds: new Set(devices.filter((d) => d.ownerId === input.payerId).map((d) => d.id)),
      serverMode,
      unattended,
    });
    const resolution = resolveRunRunner({
      payerUserId: input.payerId,
      choice,
      preferredDeviceId,
      devices,
      start: unattended ? 'unattended' : 'attended',
      queue: runQueue(input.context),
      serverMode: agentServerMode(this.#d.ctx.config),
    });
    return { ...resolution, choice };
  }

  async #existingRun(agentId: Id, key: string): Promise<LiveRun | null> {
    const { ctx } = this.#d;
    const run = await repo.findRunByIdempotencyKey(ctx.db, agentId, key);
    if (!run) return null;
    const live = this.#live.get(run.id);
    if (live) return live;
    const h = await this.#rehydrate(run.id);
    if (!h) return null;
    if (FINISHED_STATUSES.has(h.run.status) && !h.live.finished) {
      h.live.finish({ runId: run.id, status: h.run.status, result: h.run.result ?? null, error: h.run.error ?? null });
    }
    return h.live;
  }

  async #chooseReviewer(agent: AgentDetails, spec: ReviewerSpec, payerId: Id, options: RunAgentOptions, context: AgentRunContext): Promise<ReviewerChoice> {
    const { ctx, providers } = this.#d;
    const given = Array.isArray(context.authorModels) ? context.authorModels.filter((a) => a && typeof a.provider === 'string') : [];
    const fromTask = context.taskId && isUuid(context.taskId) ? await repo.codeAuthorsOfTask(ctx.db, context.taskId).catch(() => []) : [];
    const authors = [...given, ...fromTask];
    const taken = Array.isArray(context.otherReviewers) ? context.otherReviewers.filter((a) => a && typeof a.provider === 'string') : [];
    if (spec.kind === 'model') return chooseReviewer({ spec, authors, agent, candidates: [] });
    const requested = options.runnerTarget?.trim() || (typeof context['runnerTarget'] === 'string' ? context['runnerTarget'] : '') || agent.runnerTarget || RUNNER_SERVER;
    const onServer = this.serverAgents && parseRunnerTarget(requested)?.kind === 'server';
    const candidates: ReviewerCandidate[] = [];
    for (const p of (await providers.info()).filter((x) => x.available)) {
      const limits = (await providers.latestLimits([payerId], p.id).catch(() => null))?.get(payerId) ?? null;
      const hit = limitPauseWindow(limits);
      let skip: ReviewerSkip | undefined = hit ? { provider: p.id, why: 'limit', window: hit.label, usedPercent: hit.usedPercent } : undefined;
      if (!skip && onServer) {
        const account = await providers.serverStatus(payerId, p.id).catch(() => null);
        if (!account?.connected) skip = { provider: p.id, why: 'no_account' };
      }
      candidates.push({ id: p.id, models: p.models.map((m) => m.id), ...(skip ? { skip } : {}) });
    }
    return chooseReviewer({ spec, authors, agent, candidates, taken });
  }

  async emitPlan(plan: RunPlan): Promise<void> {
    return this.#gates.emitPlan(plan);
  }

  async continuePlan(runId: Id, input: { phase: RunPlanPhase; prompt: string }): Promise<void> {
    return this.#gates.continuePlan(runId, input);
  }

  async #chatTrigger(context: AgentRunContext): Promise<ChatTrigger | null> {
    const id = uuidOrNull(context['chatMessageId']);
    if (!id || !context.channelId) return null;
    const message = await this.#d.ctx.services
      .optional('chat')
      ?.getMessage(id)
      .catch(() => null);
    if (!message || message.channelId !== context.channelId) return null;
    const meta = message.metadata ?? {};
    return {
      messageId: message.id,
      authorKind: message.author.kind,
      authorId: message.author.kind === 'system' ? null : message.author.id,
      body: message.body,
      parentRunId: uuidOrNull(meta['runId']) ?? uuidOrNull(meta['agentRunId']),
    };
  }

  async #assertInvocation(agent: AgentDetails, callerId: Id, role: OrgRole, context: AgentRunContext, trigger: ChatTrigger | null): Promise<void> {
    const { ctx } = this.#d;
    const via = uuidOrNull(context['chatMessageId']) && context.channelId ? 'chat' : 'other';
    let member = false;
    if (via === 'chat') {
      member =
        (await ctx.services
          .optional('chat')
          ?.canWrite(callerId, context.channelId!)
          .catch(() => false)) ?? false;
    }
    const decision = decideInvocation({ agent, callerId, callerIsAdmin: roleAtLeast(role, 'admin'), via, callerIsChannelMember: member });
    if (decision.allowed) return;
    const ownerId = agentOwnerId(agent);
    const owner = ownerId ? await ctx.identity.getUser(ownerId).catch(() => null) : null;
    const message = refusalMessage({ agentName: agent.name, reason: decision.reason, policy: invocationPolicyOf(agent), ownerName: owner ? owner.name || owner.email : null, via });
    await ctx.audit({
      orgId: agent.orgId,
      actor: { kind: 'user', id: callerId },
      action: 'agent.invocation.refused',
      target: agent.id,
      data: {
        reason: decision.reason,
        via,
        ...(trigger ? { messageId: trigger.messageId } : {}),
        ...(context.workflowRunId ? { workflowRunId: context.workflowRunId } : {}),
        ...(context.automationId ? { automationId: context.automationId } : {}),
      },
    });
    throw new HttpError(403, decision.reason === 'disabled' ? 'agent_disabled' : 'agent_invocation_denied', message);
  }

  async #ownerCommand(agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, command: OwnerCommand, role: OrgRole): Promise<LiveRun> {
    const { ctx } = this.#d;
    const callerId = options.actingUserId;
    if (!canUseOwnerCommands({ callerId, ownerId: agentOwnerId(agent), callerIsAdmin: roleAtLeast(role, 'admin') })) {
      throw new HttpError(403, 'owner_command_denied', sm('onlyAgentOwnerAdminGiveCommand', { command, name: agent.name }));
    }
    const user = await ctx.identity.getUser(callerId).catch(() => null);
    const who = user ? user.name || user.email : 'the owner';
    let reply: string;
    switch (command) {
      case 'stop': {
        const active = await repo.activeRunsOf(ctx.db, agent.id, options.context.channelId ?? null);
        const here = active.filter((r) => r.channelId === (options.context.channelId ?? null));
        const targets = here.length ? here : active;
        let stopped = 0;
        for (const r of targets) if (await this.cancel(r.id, `Stopped with the !stop command (${who})`).catch(() => false)) stopped++;
        reply = stopped ? `Stopped ${stopped === 1 ? 'the current run' : `the runs (${stopped})`} of the agent ${agent.name}.` : `Agent ${agent.name} has no run to stop now.`;
        break;
      }
      case 'reset':
        await repo.updateAgentRow(ctx.db, agent.id, { sessionResetAt: new Date().toISOString() });
        reply = `Starting over: the next conversations with the agent ${agent.name} will not continue the previous sessions.`;
        break;
      case 'off': {
        if (agent.disabledAt) {
          reply = `Agent ${agent.name} is already turned off. Turn it on with the \`!on\` command or on the agent page.`;
          break;
        }
        const updated = await repo.updateAgentRow(ctx.db, agent.id, { disabledAt: new Date().toISOString(), disabledBy: callerId });
        if (updated) await ctx.bus.emit('agent.updated', { agent: updated }, { audience: { org: agent.orgId } });
        reply = `Turned off the agent ${agent.name}. It will not answer mentions or run in workflows or automations until you turn it on (\`!on\` or on the agent page).`;
        break;
      }
      case 'on': {
        if (!agent.disabledAt) {
          reply = `Agent ${agent.name} is turned on. ${OWNER_COMMAND_HELP}`;
          break;
        }
        const updated = await repo.updateAgentRow(ctx.db, agent.id, { disabledAt: null, disabledBy: null });
        if (updated) await ctx.bus.emit('agent.updated', { agent: updated }, { audience: { org: agent.orgId } });
        reply = `Turned on the agent ${agent.name}; it answers mentions and runs in workflows again.`;
        break;
      }
    }
    await ctx.audit({ orgId: agent.orgId, actor: { kind: 'user', id: callerId }, action: `agent.command.${command}`, target: agent.id, data: { channelId: options.context.channelId ?? null } });
    const context: AgentRunContext = {
      ...options.context,
      ownerCommand: command,
      provenance: {
        kind: 'user',
        actorId: callerId,
        ...(options.context['chatMessageId'] ? { sourceId: String(options.context['chatMessageId']) } : {}),
        onBehalfOfOwner: callerId === agentOwnerId(agent),
      },
    };
    const run = await repo.insertRun(ctx.db, {
      agentId: agent.id,
      orgId: agent.orgId,
      actingUserId: callerId,
      prompt: `!${command}`,
      context,
      provider: agent.provider,
      model: null,
      runner: RUNNER_SERVER,
      runtime: 'sdk',
      provenance: context.provenance ?? null,
      projectId: await resolveRunProject(ctx, agent.orgId, context),
    });
    await repo.insertRunEvent(ctx.db, run.id, 0, { type: 'message', text: reply });
    await repo.insertRunEvent(ctx.db, run.id, 1, { type: 'done', result: reply, status: 'succeeded' });
    await repo.updateRun(ctx.db, run.id, { status: 'succeeded', result: reply, finished: true, eventCount: 2 });
    const live = new LiveRun({ runId: run.id, agentId: agent.id, orgId: agent.orgId, actingUserId: callerId });
    live.finish({ runId: run.id, status: 'succeeded', result: reply, error: null });
    return live;
  }

  #caps(options: { actingUserId: Id; context: AgentRunContext }): RunCapabilities {
    return capabilitiesFor(options.context.provenance, options.actingUserId);
  }

  async #guards(agent: AgentDetails, options: { prompt: string; context: AgentRunContext }): Promise<RunGuardSpec> {
    const taskId = options.context.taskId;
    const task = taskId
      ? await this.#d.ctx.services
          .optional('tasks')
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

  #recordUsage(live: LiveRun, agentId: Id, usage: TokenUsage): void {
    const { ctx } = this.#d;
    let meta = this.#usageMeta.get(live.runId);
    if (!meta) {
      meta = (async () => {
        const [run, agent] = await Promise.all([repo.getRun(ctx.db, live.runId), repo.getAgent(ctx.db, agentId)]);
        if (!run || !agent) return null;
        const owner = agentOwnerId(agent);
        return {
          input: {
            runId: run.id,
            agentId,
            orgId: run.orgId,
            userId: live.executorUserId,
            provider: run.provider,
            model: run.model,
            trigger: run.provenance?.kind ?? null,
            workflowRunId: uuidOrNull(run.context.workflowRunId),
          },
          audience: [live.executorUserId, run.actingUserId, ...(owner ? [owner] : [])],
        };
      })().catch((err: unknown) => {
        ctx.log.warn({ err, runId: live.runId }, 'usage metadata unavailable');
        return null;
      });
      this.#usageMeta.set(live.runId, meta);
    }
    void meta.then((m) => (m ? this.#usage.record(m.input, usage, m.audience) : null));
  }

  #trackActivity(runId: Id, agentId: Id, seq: number, event: AgentRunEvent): void {
    const entry = this.#activityEntry(runId, 0);
    entry.chain = entry.chain
      .then(async () => {
        const rows = entry.tracker.push(seq, event as ActivityEvent);
        for (const row of rows) await this.#d.ctx.bus.emit('agent.activity.row', { runId, agentId, row }, { audience: { topic: `agent.run:${runId}` } });
      })
      .catch((err: unknown) => this.#d.ctx.log.debug({ err, runId }, 'activity row failed'));
  }

  #activityEntry(runId: Id, startSeq: number): { tracker: ActivityTracker; chain: Promise<void> } {
    let entry = this.#activity.get(runId);
    if (entry) return entry;
    const tracker = new ActivityTracker(runId);
    const seeded = (entry = {
      tracker,
      chain:
        startSeq > 0
          ? Promise.all([repo.listRunEvents(this.#d.ctx.db, runId), repo.getRun(this.#d.ctx.db, runId)])
              .then(([events, run]) => {
                if (run?.cwd) tracker.setCwd(run.cwd);
                for (const e of events) tracker.push(e.seq, e.data as ActivityEvent, e.createdAt);
              })
              .catch(() => {})
          : Promise.resolve(),
    });
    this.#activity.set(runId, seeded);
    return seeded;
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
      if (h && h.run.status === 'waiting_for_runner' && !h.live.finished) {
        h.live.cancelReason = reason ?? 'Cancelled';
        await this.#finalize(h.live, h.agent, h.io, { status: 'cancelled', result: null, error: h.live.cancelReason, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
        return true;
      }
      live = this.#live.get(runId);
    }
    if (!live || live.finished) return false;
    await live.cancel(reason);
    await this.#d.approvals.cancelRun(runId);
    if (live.execution) {
      const execLive = live;
      setTimeout(() => {
        if (execLive.finished) return;
        const io = this.#ios.get(runId);
        void repo.getRun(this.#d.ctx.db, runId).then(async (run) => {
          const stored = run ? await repo.getAgent(this.#d.ctx.db, run.agentId) : null;
          const agent = run && stored ? withRunModel(stored, run) : null;
          if (run && agent && io && !execLive.finished) {
            execLive.execution = null;
            await this.#finalize(
              execLive,
              agent,
              io,
              { status: 'cancelled', result: null, error: execLive.cancelReason ?? 'Cancelled', usage: null },
              { actingUserId: run.actingUserId, context: run.context },
            );
          }
        });
      }, 15_000).unref?.();
    }
    return true;
  }

  async close(): Promise<void> {
    this.#closing = true;
    const active = [...this.#live.values()].filter((r) => !r.finished);
    const survivors = active.filter((r) => this.#coreRuns.has(r.runId));
    for (const r of survivors) {
      this.#d.core?.unbind(r.runId);
      this.#d.approvals.detachRun(r.runId);
    }
    const onDevice = active.filter((r) => this.#deviceRuns.has(r.runId));
    for (const r of onDevice) this.#d.approvals.detachRun(r.runId);
    const rest = active.filter((r) => !this.#coreRuns.has(r.runId) && !this.#deviceRuns.has(r.runId) && !r.parked);
    await Promise.all(rest.map((r) => this.cancel(r.runId, 'The server is shutting down')));
    await Promise.race([Promise.all(rest.map((r) => r.done)), new Promise((r) => setTimeout(r, 10_000))]);
  }

  async serverRuntime(): Promise<'core' | 'sdk' | 'unavailable' | 'off'> {
    if (!this.serverAgents) return 'off';
    const mode = this.#d.runtime ?? 'sdk';
    if (mode === 'sdk' || !this.#d.core) return 'sdk';
    const client = await this.#d.core.connect();
    if (client) return 'core';
    return mode === 'core' ? 'unavailable' : 'sdk';
  }

  async serverSandbox(): Promise<AgentRunSandbox> {
    if (coreIsolationConfig(this.#d.ctx.config.moduleEnv).sandbox === 'none') return 'none';
    if ((await this.serverRuntime()) !== 'core') return 'none';
    const client = await this.#d.core?.connect();
    if (!client) return 'none';
    try {
      return agentRunSandbox((await client.status()).isolation.sandbox) ?? 'none';
    } catch {
      return 'none';
    }
  }

  async refreshAgentStatus(agentId: Id, input: { runId: Id; finishedTurn?: boolean; reason?: string | null }): Promise<void> {
    const { ctx } = this.#d;
    const prev = this.#statusLocks.get(agentId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const statuses = await repo.activeRunStatuses(ctx.db, agentId);
        const status = aggregateStatus(statuses, true);
        const row = await repo.setAgentStatus(ctx.db, agentId, {
          status,
          reason: status === 'done' ? (input.reason ?? null) : status === 'blocked' ? (statuses.includes('blocked') ? 'approval' : 'waiting_for_runner') : null,
          runId: input.runId,
          finishedTurn: input.finishedTurn ?? false,
        });
        if (row) {
          await ctx.bus.emit(
            'agent.status.changed',
            { agentId, orgId: row.orgId, status: row.status, runId: input.runId, ...(input.reason ? { reason: input.reason } : {}) },
            { audience: { org: row.orgId } },
          );
        }
      });
    this.#statusLocks.set(agentId, next);
    try {
      await next;
    } finally {
      if (this.#statusLocks.get(agentId) === next) this.#statusLocks.delete(agentId);
    }
  }

  #io(live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>, startSeq = 0): RunIO {
    const { ctx } = this.#d;
    const { runId } = live;
    let seq = startSeq;
    let persistChain: Promise<void> = Promise.resolve();
    let closed = false;
    this.#activityEntry(runId, startSeq);
    const io: RunIO = {
      emit: (event: AgentRunEvent) => {
        if (closed) return;
        if (event.type === 'done') closed = true;
        if (event.type === 'rate_limit') {
          void this.#d.providers
            .recordLimits(live.executorUserId, event.limits.provider || 'claude', event.limits, { runId })
            .catch((err: unknown) => ctx.log.warn({ err, runId }, 'recording pushed limits failed'));
          this.#parking.noteLimits(live, event.limits);
        }
        if (event.type === 'usage') this.#recordUsage(live, agent.id, event.usage);
        live.push(event);
        void ctx.bus.emit('agent.run.event', { runId, agentId: agent.id, event }, { audience: { topic: `agent.run:${runId}` } });
        if (event.type === 'text_delta') return;
        const n = seq++;
        persistChain = persistChain.then(() => repo.insertRunEvent(ctx.db, runId, n, event)).catch((err: unknown) => ctx.log.warn({ err, runId }, 'persisting run event failed'));
        this.#trackActivity(runId, agent.id, n, event);
        if (event.type === 'tool_result' || event.type === 'usage') {
          void this.#parking.atStepBoundary(live, agent);
          void this.#parking.flowAtStepBoundary(live, agent);
        }
      },
      setStatus: async (status: RunStatus, alongside?: (tx: Tx) => Promise<void>) => {
        live.status = status;
        if (alongside)
          await ctx.db.begin(async (tx) => {
            await repo.updateRun(tx, runId, { status });
            await alongside(tx);
          });
        else await repo.updateRun(ctx.db, runId, { status });
        io.emit({ type: 'status', status });
        await this.refreshAgentStatus(agent.id, { runId });
      },
      flush: () => persistChain,
      seq: () => seq,
    };
    return io;
  }

  async #execute(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, blocked: RunRunnerBlockReason | null = null): Promise<void> {
    const run = await repo.getRun(this.#d.ctx.db, live.runId);
    const io = this.#io(live, agent);
    this.#ios.set(live.runId, io);
    if (blocked) {
      const error = runnerBlockedError(blocked, runQueue(options.context));
      io.emit({ type: 'error', message: error });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
      return;
    }
    if (live.reviewer) {
      const names = Object.fromEntries((await this.#d.providers.info().catch(() => [])).map((p) => [p.id, p.name]));
      io.emit({ type: 'thinking', text: reviewerNotice(live.reviewer, names) });
    }
    const exhausted = await this.#parking.payerExhausted(live, agent);
    if (exhausted) {
      io.emit({ type: 'error', message: exhausted });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error: exhausted, usage: null }, options);
      return;
    }
    const first = live.planPhase === 'planning' ? { ...options, prompt: `${options.prompt}\n\n${PLAN_FIRST_INSTRUCTIONS}` } : options;
    if (run && run.runner.startsWith('device:')) return this.#run({ kind: 'device', client: null }, live, agent, first, io);
    return this.#executeOnServer(live, agent, first, io);
  }

  async #finalize(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    out: { status: RunStatus; result: string | null; error: string | null; usage: TokenUsage | null; providerSessionId?: string | null; interrupted?: 'restart' },
    options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext },
  ): Promise<void> {
    const { ctx } = this.#d;
    const { runId } = live;
    if (live.finished) return;
    if (live.planSubmitted && !live.abort.signal.aborted) return this.#gates.parkForPlan(live, agent, io, out);
    if (live.limitPausing && !live.abort.signal.aborted && out.status !== 'succeeded') return this.#parking.park(live, agent, io, out);
    if (live.flowPausing && !live.abort.signal.aborted && out.status !== 'succeeded') return this.#parking.park(live, agent, io, out, 'flow_budget');
    live.flowPausing = null;
    if (out.interrupted === 'restart' && !live.abort.signal.aborted && out.status !== 'succeeded') return this.#parking.park(live, agent, io, out, 'restart');
    live.limitPausing = null;
    const { status, result, error, usage } = out;
    io.emit({ type: 'done', result, status });
    await io.flush();
    await this.#usageMeta.get(runId)?.catch(() => null);
    await this.#usage.finish(runId);
    await this.#activity.get(runId)?.chain;
    if (out.providerSessionId !== undefined) await repo.updateRun(ctx.db, runId, { providerSessionId: out.providerSessionId });
    await repo.updateRun(ctx.db, runId, { status, result, error, usage, finished: true, eventCount: io.seq() });
    live.status = status;
    if (live.planPhase !== null) await this.#parking.cancelPendingPlan(runId);
    this.#tools.forget(runId);
    this.#deviceRuns.delete(runId);
    await this.#d.tokens?.finish(runId).catch((err: unknown) => ctx.log.warn({ err, runId }, 'expiring run tokens failed'));
    const core = this.#coreRuns.get(runId);
    if (core) {
      this.#coreRuns.delete(runId);
      this.#d.core?.unbind(runId);
      if (core.sessionId) void core.client.kill({ sessionId: core.sessionId }).catch(() => {});
    }
    const participants = runParticipants({ actingUserId: live.actingUserId, executorUserId: live.executorUserId });
    if (await repo.clearRunStatusLine(ctx.db, agent.id, runId).catch(() => false)) {
      await ctx.bus.emit('agent.status_line.changed', { agentId: agent.id, orgId: agent.orgId, statusLine: null }, { audience: { users: participants } });
    }
    await this.refreshAgentStatus(agent.id, { runId, finishedTurn: true, reason: status === 'succeeded' ? null : status });
    await this.#d.reviews?.completeRun(runId).catch((err: unknown) => ctx.log.warn({ err, runId }, 'result review failed'));
    const channelId = typeof options.context.channelId === 'string' ? options.context.channelId : null;
    await ctx.bus.emit('agent.run.finished', { runId, agentId: agent.id, status, result, error }, { audience: { users: participants } });
    live.finish({ runId, status, result, error });

    const background = Date.now() - live.startedAt >= BACKGROUND_RUN_MS;
    const fromChat = (Boolean(options.context.channelId) && !background) || Boolean(options.context.workflowRunId);
    if (status === 'failed') {
      await this.#notify(options.actingUserId, { kind: 'agent', title: sm('notify.agentError', { agent: agent.name }), body: error ?? '', link: `/agents/runs/${runId}` });
    } else if (options.context.waitForMe && (await this.#waitsForPerson(runId))) {
      await this.#notify(options.actingUserId, {
        kind: 'agent',
        title: sm('notify.agentWaiting', { agent: agent.name }),
        body: (result ?? error ?? '').slice(0, 200),
        link: `/agents/runs/${runId}${RUN_WAITING_HASH}`,
      });
    } else if (status === 'succeeded' && !fromChat) {
      const link =
        background && channelId
          ? pauseLink({
              runId,
              chat: { channelId, threadId: null, triggerMessageId: null, conversationId: typeof options.context['conversationId'] === 'string' ? options.context['conversationId'] : null },
            })
          : `/agents/runs/${runId}`;
      await this.#notify(options.actingUserId, {
        kind: 'agent',
        title: background ? sm('notify.agentFinishedBackground', { agent: agent.name }) : sm('notify.agentFinished', { agent: agent.name }),
        body: (result ?? '').slice(0, 200),
        link,
      });
    }
    setTimeout(() => {
      if (this.#live.get(runId) === live) {
        this.#live.delete(runId);
        this.#ios.delete(runId);
        this.#activity.delete(runId);
        this.#usageMeta.delete(runId);
      }
    }, KEEP_FINISHED_MS).unref?.();
  }

  async #executeOnServer(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    return this.#run(await chooseServerBackend(this.#d, this.serverAgents, agent, options, runQueue(options.context)), live, agent, options, io);
  }

  async #run(choice: BackendChoice, live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    if (choice.kind === 'blocked') {
      io.emit({ type: 'error', message: choice.error });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error: choice.error, usage: null }, options);
      return;
    }
    return this.#backends[choice.kind].execute({ live, agent, options, io, client: choice.client });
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

  async reattachCoreRuns(): Promise<Id[]> {
    return this.#core.reattachAll();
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
      live.planPhase = run.planPhase ?? null;
      if (run.context.reviewer) live.reviewer = run.context.reviewer;
      this.#live.set(runId, live);
    }
    if (!io) {
      io = this.#io(live, agent, await repo.maxEventSeq(ctx.db, runId));
      this.#ios.set(runId, io);
    }
    return { live, agent, run, io };
  }

  async resume(runId: Id): Promise<boolean> {
    const { ctx } = this.#d;
    const h = await this.#rehydrate(runId);
    if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', sm('runNotWaitingDevice'));
    const job = await repo.getRunnerJob(ctx.db, runId);
    if (!job) throw new HttpError(409, 'no_job', sm('noJobDataMoveRunServer'));
    const options = { actingUserId: h.run.actingUserId, context: h.run.context };
    const anyDevice = h.run.context['requestedRunner'] === 'my-device';
    const placed = await this.#placeRun({
      payerId: resolveRunPayer(h.run).userId,
      orgId: h.run.orgId,
      agent: h.agent,
      option: anyDevice ? 'my-device' : h.run.runner,
      context: h.run.context,
    });
    if (placed.kind === 'blocked') {
      const error = runnerBlockedError(placed.reason, runQueue(h.run.context));
      h.io.emit({ type: 'error', message: error });
      await this.#finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, options);
      return false;
    }
    if (placed.kind === 'server') return false;
    let target = h.run.runner;
    if (`device:${placed.deviceId}` !== target) {
      target = `device:${placed.deviceId}`;
      await repo.updateRun(ctx.db, runId, { runner: target });
    }
    const fresh: RunnerJob = job.attachments?.length ? { ...job, attachments: this.#device.runAttachments(job.attachments.map((a) => ({ ...a, url: a.url.split('?')[0]! }))) } : job;
    return this.#device.dispatch(h.live, h.agent, h.io, fresh, target, options);
  }

  async expireRunnerWaits(now: Date = new Date()): Promise<number> {
    const { ctx } = this.#d;
    let blocked = 0;
    for (const runId of await repo.expiredRunnerWaits(ctx.db, now)) {
      try {
        const h = await this.#rehydrate(runId);
        if (!h || h.run.status !== 'waiting_for_runner' || h.live.finished) continue;
        const error = runnerBlockedError('wait_expired', runQueue(h.run.context), { continuation: h.run.context.continuation?.session === 'same' });
        h.io.emit({ type: 'error', message: error });
        await this.#finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
        blocked++;
      } catch (err) {
        ctx.log.warn({ err, runId }, 'blocking a run that waited for a device failed');
      }
    }
    return blocked;
  }

  async moveToServer(runId: Id): Promise<void> {
    const { ctx } = this.#d;
    if (!this.serverAgents) throw new HttpError(409, 'server_disabled', sm('serverAgentsOff'));
    const h = await this.#rehydrate(runId);
    if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', sm('runNotWaitingDevice'));
    await repo.updateRun(ctx.db, runId, { runner: RUNNER_SERVER });
    h.io.emit({ type: 'thinking', text: 'Moved to the server.' });
    const options = {
      prompt: h.run.prompt,
      actingUserId: h.run.actingUserId,
      executorUserId: h.live.executorUserId,
      context: h.run.context,
      ...(h.run.model ? { model: h.run.model } : {}),
    };
    void this.#executeOnServer(h.live, h.agent, options, h.io).catch((err: unknown) => ctx.log.error({ err, runId }, 'agent run crashed'));
  }

  async onDeviceOnline(device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
    const ids = await repo.waitingRunsFor(this.#d.ctx.db, { deviceId: device.id, ownerId: device.ownerId, orgId: device.orgId });
    let started = 0;
    for (const id of ids) {
      try {
        if (await this.resume(id)) started++;
      } catch (err) {
        this.#d.ctx.log.warn({ err, runId: id }, 'resuming waiting run failed');
      }
    }
    return started;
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

  async #waitsForPerson(runId: Id): Promise<boolean> {
    const w = await repo.getResumeWindow(this.#d.ctx.db, runId).catch(() => null);
    const end = w ? resumeWindowEndsAt(w) : null;
    return Boolean(end && end.getTime() > Date.now());
  }

  async #notify(userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }): Promise<void> {
    const locale = await this.#d.ctx.identity.localeOf(userId);
    await this.#d.ctx.bus.emit(
      'notification',
      {
        notification: {
          id: randomUUID(),
          kind: n.kind,
          title: renderLocalizable(locale, n.title),
          body: renderLocalizable(locale, n.body),
          link: n.link,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [userId] } },
    );
  }

  async #resumeSession(agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, runner: string): Promise<string | null> {
    const { db } = this.#d.ctx;
    if (!this.#caps(options).resume) return null;
    const key = options.context['conversationKey'];
    const byKey = typeof key === 'string' ? await repo.findConversationSession(db, agent.id, options.actingUserId, key, agent.provider, runner) : null;
    if (byKey) return byKey;
    const from = options.context['resumeRunId'];
    return typeof from === 'string' ? repo.findRunSession(db, from, { agentId: agent.id, executorId: options.executorUserId ?? options.actingUserId, provider: agent.provider, runner }) : null;
  }

  async #routeRepo(
    agent: AgentDetails,
    options: RunAgentOptions & { context: AgentRunContext },
    plan: RunRepoPlan,
    live: LiveRun | undefined,
    io: RunIO | undefined,
  ): Promise<{ kind: 'repo'; repo: ProjectRepo | null } | { kind: 'unanswered'; reason: string }> {
    const { ctx } = this.#d;
    if (plan.route.kind !== 'ambiguous') return { kind: 'repo', repo: plan.route.kind === 'resolved' ? plan.route.repo : null };
    if (!live) return { kind: 'unanswered', reason: 'the project has several repositories and none was chosen. Using the agent working directory.' };
    const outcome = await askForRepo(ctx, {
      agent,
      actingUserId: options.actingUserId,
      runId: live.runId,
      context: options.context,
      plan: plan as RunRepoPlan & { route: { kind: 'ambiguous' } },
      taskKey: null,
      signal: live.abort.signal,
      onAsked: async () => {
        io?.emit({ type: 'thinking', text: 'The project has several repositories: waiting for a person to choose where to work.' });
        await io?.setStatus('blocked');
      },
    });
    if (!live.abort.signal.aborted && !live.finished) await io?.setStatus('running');
    if (outcome.kind === 'unanswered') return { kind: 'unanswered', reason: `${outcome.reason}. Using the agent working directory (without a repository).` };
    const repo = outcome.repo;
    io?.emit({ type: 'thinking', text: `Repository: ${repo.name} (chosen by: ${outcome.by})` });
    const task = plan.task;
    if (task && !task.repoId) {
      await ctx.services
        .optional('tasks')
        ?.updateTask(task.id, { repoId: repo.id }, { kind: 'agent', id: agent.id })
        .catch((err: unknown) => ctx.log.warn({ err, taskId: task.id }, 'agents: could not save the chosen repository on the task'));
    }
    return { kind: 'repo', repo };
  }

  async #deviceRoute(
    agent: AgentDetails,
    options: RunAgentOptions & { context: AgentRunContext },
    live: LiveRun,
    io: RunIO,
  ): Promise<{ project: Project | null; repo: ProjectRepo | null; note: string | null }> {
    const { ctx } = this.#d;
    const projectId = options.context.projectId ?? null;
    const contextProject = projectId ? await ctx.identity.getProject(projectId).catch(() => null) : null;
    const project = contextProject && contextProject.orgId === agent.orgId ? contextProject : null;
    if (options.context.workspace === 'none' || claudeImportOf(options.context)) return { project, repo: null, note: null };
    const plan = await planRunRepo(ctx, agent.orgId, options.context).catch((err: unknown) => {
      ctx.log.warn({ err }, 'agents: repository routing unavailable');
      return null;
    });
    if (plan) {
      const routed = await this.#routeRepo(agent, options, plan, live, io);
      if (routed.kind === 'unanswered') return { project: null, repo: null, note: routed.reason };
      return { project: plan.project, repo: routed.repo, note: null };
    }
    if (!project) return { project: null, repo: null, note: null };
    const repos = await ctx.identity.listProjectRepos(project.id).catch(() => [] as ProjectRepo[]);
    const route = resolveRepoRoute({ repos });
    if (route.kind === 'resolved') return { project, repo: route.repo, note: null };
    if (route.kind === 'ambiguous') return { project: null, repo: null, note: 'the project has several repositories, and the run points to none. Using the agent working directory on the device.' };
    return { project, repo: null, note: null };
  }

  async #workspace(agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, opts: { perUser?: boolean; live?: LiveRun; io?: RunIO } = {}): Promise<WorkspaceInfo> {
    const { ctx, workspaces } = this.#d;
    const owner = opts.perUser ? (options.executorUserId ?? options.actingUserId) : undefined;
    if (options.cwd) return { cwd: options.cwd, kind: 'custom', branch: null };
    const plan = await planRunRepo(ctx, agent.orgId, options.context).catch((err: unknown) => {
      ctx.log.warn({ err }, 'agents: repository routing unavailable');
      return null;
    });
    if (!plan) return workspaces.scratch(agent.id, owner);
    const { project, task } = plan;
    const fallback = async (reason: string): Promise<WorkspaceInfo> => ({ ...(await workspaces.scratch(agent.id, owner)), note: reason });
    try {
      const routed = await this.#routeRepo(agent, options, plan, opts.live, opts.io);
      if (routed.kind === 'unanswered') return await fallback(routed.reason);
      const repo = routed.repo;
      const github = await ctx.services
        .optional('automations')
        ?.githubAccess(agent.orgId, project.id)
        .catch(() => null);
      const access = github ? (repo ? { token: github.token } : github) : undefined;
      const info = task
        ? await workspaces.forTask({ task: { id: task.id, number: task.number }, project, repo, ...(access ? { github: access } : {}), ...(owner ? { owner } : {}) })
        : repo
          ? await workspaces.forRun({ runId: opts.live?.runId ?? randomUUID(), project, repo, ...(access ? { github: access } : {}), ...(owner ? { owner } : {}) })
          : await workspaces.scratch(agent.id, owner);
      return repo ? { ...info, repoId: repo.id } : info;
    } catch (err) {
      return fallback(`could not prepare a git worktree (${err instanceof Error ? err.message : String(err)}). Using the agent working directory.`);
    }
  }

  async #promptInput(
    agent: AgentDetails,
    options: RunAgentOptions & { context: AgentRunContext },
    workspace: WorkspaceInfo,
    skills: { name: string; description: string }[],
    tools: ToolDefinition[],
    runId: Id,
  ): Promise<PromptInput> {
    const { ctx } = this.#d;
    const knowledge = ctx.services.optional('knowledge');
    const projectId = options.context.projectId ?? (agent.knowledgeScope.kind === 'project' ? agent.knowledgeScope.projectId : null);
    const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        ctx.log.warn({ err }, 'prompt context unavailable');
        return fallback;
      }
    };
    const caps = this.#caps(options);
    const stylePerson = replyStylePerson(options.context.provenance, options.actingUserId);
    const [user, orgs, project, task, guidelines, userMemories, agentMemories, personSettings, longFlow] = await Promise.all([
      ctx.identity.getUser(options.actingUserId),
      safe(() => ctx.identity.listOrgs(options.actingUserId), []),
      projectId ? safe(() => ctx.identity.getProject(projectId), null) : Promise.resolve(null),
      options.context.taskId ? safe(async () => (await ctx.services.optional('tasks')?.getTask(options.context.taskId!)) ?? null, null) : Promise.resolve(null),
      knowledge ? safe(async () => (await knowledge.guidelinesFor(projectId, agent.orgId)).text, '') : Promise.resolve(''),
      knowledge && caps.personalMemory
        ? safe(() => knowledge.recall({ orgId: agent.orgId, owner: { kind: 'user', id: options.actingUserId }, limit: 20 }), [] as MemoryItem[])
        : Promise.resolve([] as MemoryItem[]),
      knowledge && caps.agentMemory
        ? safe(async () => {
            const items = await knowledge.recall({
              orgId: agent.orgId,
              owner: { kind: 'agent', id: agent.id },
              limit: 30,
              ...(caps.agentPrivateMemory ? {} : { sharedOnly: true }),
              ...(projectId ? { projectId } : {}),
            });
            return items.filter((m) => !isPendingSuggestion(m)).slice(0, 20);
          }, [] as MemoryItem[])
        : Promise.resolve([] as MemoryItem[]),
      stylePerson ? safe(() => ctx.identity.getSettings(stylePerson), null) : Promise.resolve(null),
      safe(() => getRunLongFlow(ctx.db, runId), null),
    ]);
    const openQuestions = stylePerson
      ? await safe(
          () =>
            listOpenQuestions(ctx, {
              orgId: agent.orgId,
              personId: stylePerson,
              viewerId: options.actingUserId,
              runChannelId: typeof options.context.channelId === 'string' ? options.context.channelId : null,
              limit: MAX_OPEN_QUESTIONS,
            }),
          [],
        )
      : [];
    const repos = project && project.orgId === agent.orgId ? await safe(() => ctx.identity.listProjectRepos(project.id), [] as ProjectRepo[]) : [];
    const person = openQuestions.length ? (stylePerson === options.actingUserId ? user : await safe(() => ctx.identity.getUser(stylePerson!), null)) : null;
    return {
      agent,
      user: user ? { name: user.name || user.email, email: user.email } : null,
      org: orgs.find((o) => o.id === agent.orgId) ?? null,
      project: project && project.orgId === agent.orgId ? { name: project.name, description: project.description, githubRepo: project.settings.githubRepo ?? null } : null,
      repos,
      task: task && task.orgId === agent.orgId ? { number: task.number, title: task.title, description: task.description, status: task.status } : null,
      guidelines,
      userMemories,
      agentMemories,
      context: transcriptInPrompt(options.prompt, options.context),
      skills,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
      workspace,
      replyStyle: agentReplyStyleOf(personSettings),
      replyLanguage: replyLanguageOf(personSettings),
      decisionMode: longFlow ? 'decide_and_report' : 'ask',
      openQuestions: openQuestions.length ? { personName: person?.name || 'this person', text: openQuestionsText(openQuestions, { selfAgentId: agent.id }) } : null,
    };
  }
}
