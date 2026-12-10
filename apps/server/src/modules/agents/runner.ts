import { randomUUID } from 'node:crypto';
import { chmod, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  agentRunNetwork,
  egressNetworkPolicy,
  type AgentEffectiveEgress,
  withoutMcpOrigins,
  type EgressNetworkPolicy,
  agentReplyStyleOf,
  agentRunSandbox,
  type AgentRunSandbox,
  canUseOwnerCommands,
  CLAUDE_SESSION_ID_RE,
  CORE_LABELS,
  BACKGROUND_RUN_MS,
  exhaustedLimitWindow,
  LIMIT_PAUSE_PERCENT,
  limitPauseWindow,
  chooseReviewer,
  reviewerNotice,
  type ReviewerCandidate,
  type ReviewerChoice,
  type ReviewerSkip,
  type ReviewerSpec,
  normalizePlan,
  parseRunnerTarget,
  RUN_RUNNER_WAIT_MS,
  RESUME_WINDOW_MS,
  RUN_WAITING_HASH,
  resumeWindowEndsAt,
  runEndOf,
  resolveRunRunner,
  type RunRunnerBlockReason,
  type RunRunnerResolution,
  PLAN_FIRST_INSTRUCTIONS,
  planFirstSupport,
  resolvePlanFirst,
  RESTART_PAUSE_WINDOW,
  resolveRepoRoute,
  resolveRunPayer,
  roleAtLeast,
  type OrgRole,
  type AgentRunContext,
  type AgentRunEvent,
  type AgentRunHandle,
  type AgentRunResult,
  type Attachment,
  type Id,
  type FlowBudgetStop,
  type LimitPause,
  type LimitPauseReason,
  type LimitPauseWindow,
  type ProviderLimits,
  type AgentPermissionMode,
  type RunPlan,
  type RunPlanPhase,
  type RunPlanSource,
  type RunInput,
  type MemoryItem,
  type Project,
  type ProjectRepo,
  type RunAgentOptions,
  type Runner,
  type RunnerExecution,
  type RunnerJob,
  type RunnerSink,
  type RunStatus,
  type StopRuleRef,
  type TokenUsage,
} from '@hive/contracts';
import type { CoreApproval, Hive5CoreClient } from '@hive/hive5-core-client';
import type { ProviderSession, ToolCallContext, ToolDefinition } from '@hive/plugin-sdk';
import type { Localizable, ModuleContext, Tx } from '../../sdk.ts';
import { agentServerMode, badRequest, HttpError, notFound, REPO_ROOT, sm, renderLocalizable } from '../../sdk.ts';
import { ActivityTracker, type ActivityEvent } from './activity.ts';
import { isUnattendedStart, markStartMode, runnerBlockedError, runnerChoice, runQueue } from './runner-choice.ts';
import type { ApprovalCenter, ApprovalOutcome } from './approvals.ts';
import type { PermissionRules } from './permission-rules.ts';
import type { StopRules } from './stop-rules.ts';
import { buildGuardSpec, guardSettingsOf, type RunGuardSpec } from './guards.ts';
import {
  agentOwnerId,
  capabilitiesFor,
  decideInvocation,
  deriveProvenance,
  effectivePermissionMode,
  executorPermissionMode,
  invocationPolicyOf,
  OWNER_COMMAND_HELP,
  parseOwnerCommand,
  refusalMessage,
  type OwnerCommand,
  type RunCapabilities,
} from './policy.ts';
import { UsageRecorder, type TurnUsageInput } from './usage.ts';
import { loadAppTools } from './apps.ts';
import { SERVER_SOURCE, type AgentRuntimeMode, type CoreBridge, type CoreRunHandlers } from './core-bridge.ts';
import { runMcpUrls, type RunTokens, type RunToolSet } from './run-mcp.ts';
import { activeCoreRuns, pendingExternalApprovals, setCoreLastSeq, type CoreRunRow } from './runtime-repo.ts';

async function cancelPendingApprovals(ctx: ModuleContext, runId: Id): Promise<void> {
  await ctx.db`UPDATE agent_approvals SET status = 'cancelled', decided_at = now() WHERE run_id = ${runId} AND status = 'pending'`;
}
import { buildSystemPrompt, replyLanguageOf, type PromptInput } from './prompt.ts';
import type { ProvidersServiceImpl } from './providers.ts';
import * as repo from './repo.ts';
import { runParticipants } from './access.ts';
import { materializeSkills, prepareSkillsPlugin, resolveSkills } from './skills.ts';
import type { Egress } from './egress.ts';
import { coreIsolation, coreIsolationConfig, HIVE_MCP_SERVER, readOnlyToolNames, sessionEnv } from './sandbox-policy.ts';
import { aggregateStatus } from './status.ts';
import { buildHiveTools, type HiveToolsContext } from './tools.ts';
import { runProjectLoader } from './tool-project.ts';
import { listOpenQuestions, MAX_OPEN_QUESTIONS, openQuestionsText } from './open-questions.ts';
import { isPendingSuggestion, replyStylePerson } from './learning.ts';
import { AFTER_RESET_MS, createPause, duePauses, flowPauseWindow, getPause, openPauseOf, pauseLink, pauseNoticeLink, pauseTitleMessage, settlePause, UNKNOWN_RESET_MS } from './limit-pause.ts';
import { resolveRunModel } from './run-model.ts';
import { RUNNER_SERVER, type AgentDetails } from './types.ts';
import { channelPlanFirst, createPlan, pendingPlanOf, planNoticeLink, settlePlan } from './plans.ts';
import { checkLongFlowRequest, getRunLongFlow, insertRunLongFlow, recordDecision } from './decide-and-report.ts';
import { bindFinishRun, recordRefusal, refusalFor, takeGrant } from './refuse-and-continue.ts';
import type { FlowBudgets } from './flow-budget.ts';
import { flowHitMessage } from './flow-budget.ts';
import { exitPlanModeText, guardToolsWhilePlanning, PLAN_READ_ONLY_REFUSAL, PLAN_SUBMITTED_MESSAGE, submitPlanTool } from './plan-tools.ts';
import type { WorkspaceInfo, WorkspaceManager } from './workspace.ts';
import { askForRepo, deviceCannotRunRepo, isUuid, planRunRepo, runnerJobRepo, type RunRepoPlan } from './repo-routing.ts';
import { resolveRunProject } from './run-project.ts';
import type { ResultReviews } from './reviews.ts';

const KEEP_FINISHED_MS = 10 * 60_000;
const LIMIT_CHECK_MS = 20_000;
const RESUME_RETRY_MS = 10 * 60_000;

export const LIMIT_RESUME_PROMPT =
  'Your work was paused because the Claude limit of the person whose account you run on reached 95%. Now you can continue: finish the task from where it stopped (check the state of the working directory and what was already done).';

async function modulesOffIn(ctx: ModuleContext, orgId: Id): Promise<string[]> {
  return (await ctx.services.optional('modules')?.offIds(orgId)) ?? [];
}

function limitRestartPrompt(prompt: string): string {
  return `${prompt}\n\n(Note: the previous attempt at this work was paused at 95% of the Claude limit. Check what was already done in the working directory and finish the task.)`;
}

export const FLOW_BUDGET_RESUME_PROMPT =
  'Your work was paused because the long flow reached its budget (agent decisions nobody has reviewed, runs, share of the limit or time). The person whose limit pays raised the budget: continue the task from where it stopped (check the state of the working directory and what was already done).';

export const RESTART_RESUME_PROMPT =
  'Your work was interrupted by a Hive5 restart (of the server or Hive5 Core). The person you work for asks you to continue: check the state of the working directory and what was already done, and finish the task.';

function restartRestartPrompt(prompt: string): string {
  return `${prompt}\n\n(Note: the previous attempt at this work was interrupted by a Hive5 restart. Check what was already done in the working directory and finish the task.)`;
}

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

export function agentSandbox(
  config: Pick<ModuleContext['config'], 'dataDir' | 'pluginsDir' | 'catalogDir' | 'secretsFile'>,
  workspace: Pick<WorkspaceInfo, 'cwd'>,
): { allowedRoots: string[]; deniedPaths: string[] } {
  return {
    allowedRoots: [workspace.cwd],
    deniedPaths: [config.dataDir, join(config.dataDir, 'users'), REPO_ROOT, config.pluginsDir, config.catalogDir, ...(config.secretsFile ? [config.secretsFile] : []), '/app', '/data'],
  };
}

export class ServerRunner implements Runner {
  readonly id = 'server';
  readonly kind = 'server' as const;
  readonly #session: ProviderSession;
  readonly #signal: AbortSignal;

  constructor(session: ProviderSession, signal: AbortSignal) {
    this.#session = session;
    this.#signal = signal;
  }

  isAvailable(): boolean {
    return true;
  }

  async start(job: Pick<RunnerJob, 'runId' | 'prompt'>, sink: RunnerSink): Promise<RunnerExecution> {
    const session = this.#session;
    const signal = this.#signal;
    void (async () => {
      let final: Extract<AgentRunEvent, { type: 'done' }> | null = null;
      let lastError: string | null = null;
      try {
        for await (const event of session.run(job.prompt, { signal })) {
          if (event.type === 'done') {
            final = event;
            continue;
          }
          if (event.type === 'status') continue;
          if (event.type === 'error') lastError = event.message;
          sink.event(event);
        }
        const status: RunStatus = signal.aborted ? 'cancelled' : (final?.status ?? (lastError ? 'failed' : 'succeeded'));
        sink.done({ status, result: final?.result ?? null, error: status === 'failed' ? (lastError ?? 'Starting the agent failed') : null, providerSessionId: session.id });
      } catch (err) {
        if (signal.aborted) sink.done({ status: 'cancelled', result: null, error: 'Cancelled' });
        else {
          const message = err instanceof Error ? err.message : String(err);
          sink.event({ type: 'error', message });
          sink.done({ status: 'failed', result: null, error: message });
        }
      }
    })();
    return {
      steer: async () => {
        throw new HttpError(409, 'not_steerable', sm('runServerDoesNotSupportSteering'));
      },
      interrupt: async () => {
        await session.interrupt().catch(() => {});
      },
    };
  }
}

interface RunIO {
  emit(event: AgentRunEvent): void;
  setStatus(status: RunStatus, alongside?: (tx: Tx) => Promise<void>): Promise<void>;
  flush(): Promise<void>;
  seq(): number;
}

class RunError extends Error {
  override name = 'RunError';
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

const EGRESS_CORE_TOO_OLD =
  'The agent network is restricted to an allowlist (Settings → Agent network), but Hive5 Core on the server is too old to enforce it. Update Hive5 Core; the run does not start without the restriction.';
const EGRESS_SDK_UNSUPPORTED =
  'The agent network is restricted to an allowlist (Settings → Agent network), which only Hive5 Core can enforce, and this run would use the built-in runtime. Start Hive5 Core on the server; the run does not start without the restriction.';
const EGRESS_DEVICE_TOO_OLD =
  'The agent network is restricted to an allowlist (Settings → Agent network), but the device has an older Hive5 Core version that cannot enforce it. Update the Hive5 app on the device or move the run to the server.';

function egressNotEnforced(why: string): string {
  return `Network: not restricted. Agents are limited to an allowlist by default (Settings → Agent network), but ${why}. Update it, or save the setting to require the restriction.`;
}
const EGRESS_DEFAULT_SDK = egressNotEnforced('this run uses the built-in runtime, which cannot enforce it (Hive5 Core can)');
const EGRESS_DEFAULT_CORE_OLD = egressNotEnforced('Hive5 Core on the server is too old to enforce it and keep Hive5 tools reachable');
const EGRESS_DEFAULT_DEVICE_OLD = egressNotEnforced('the Hive5 app on the device is too old to enforce it and keep Hive5 tools reachable');

interface RunEgress {
  network: EgressNetworkPolicy;
  byDefault: boolean;
}

export type ApprovalRelaySink = RunnerSink & Required<Pick<RunnerSink, 'approval'>>;

const FINISHED_STATUSES = new Set<RunStatus>(['succeeded', 'failed', 'cancelled']);

function runAttachmentsOf(options: Pick<RunAgentOptions, 'attachments'> & { context: AgentRunContext }): Attachment[] {
  return options.attachments ?? options.context.attachments ?? [];
}

function inlinedIds(options: { context: AgentRunContext }): Id[] {
  const ids = options.context.inlinedAttachmentIds;
  return Array.isArray(ids) ? ids.filter((x): x is Id => typeof x === 'string') : [];
}

function pendingAttachments(options: Pick<RunAgentOptions, 'attachments'> & { context: AgentRunContext }): Attachment[] {
  const skip = new Set(inlinedIds(options));
  return runAttachmentsOf(options).filter((a) => !skip.has(a.id));
}

function egressNote(network: EgressNetworkPolicy): string {
  const own = network.allow.length;
  const list = network.includeDefaults ? `the default list${own ? ` and ${own} more ${own === 1 ? 'entry' : 'entries'}` : ''}` : `${own} ${own === 1 ? 'entry' : 'entries'}`;
  return `Network: only the allowlist (${list}; Settings → Agent network). Other connections are blocked.`;
}

const FORCED_NETWORK_NOTE = 'Network: restricted to the allowlist, because a schedule, webhook or event started this run (automatic starts always run with the network restriction).';

function agentNetworkNote(eff: AgentEffectiveEgress, applied: boolean): string | null {
  if (eff.downgraded === 'full_access_not_permitted')
    return 'Network: this agent asks for full network access, which the organization no longer permits (Settings → Agent network); the run uses the org and project allowlist.';
  if (eff.downgraded === 'extra_domains_not_permitted')
    return 'Network: this agent has its own extra domains, which the organization no longer permits (Settings → Agent network); the run uses the org and project allowlist.';
  if (eff.access === 'full') return 'Network: not restricted (the agent\'s "Full access" setting).';
  if (eff.access === 'none' && applied) return "Network: none (the agent's setting): only the model provider's API and Hive5 tools.";
  if (eff.access === 'allowlist_plus' && applied && eff.extraDomains.length)
    return `Network: the allowlist plus the agent's own ${eff.extraDomains.length === 1 ? 'domain' : `${eff.extraDomains.length} domains`} (${eff.extraDomains.slice(0, 5).join(', ')}${eff.extraDomains.length > 5 ? ', …' : ''}).`;
  return null;
}

function withSuffix(prompt: string, suffix: string | undefined | null): string {
  return suffix ? `${prompt}\n\n${suffix}` : prompt;
}

interface ChatTrigger {
  messageId: Id;
  authorKind: 'user' | 'agent' | 'system';
  authorId: Id | null;
  body: string;
  parentRunId: Id | null;
}

export function providerLabel(provider: string | null | undefined): string {
  return provider === 'codex' ? 'Codex' : !provider || provider === 'claude' ? 'Claude' : provider;
}

export function coreSupportsProvider(features: readonly string[], provider: string | null | undefined): boolean {
  return !provider || provider === 'claude' || features.includes(provider);
}

const uuidOrNull = (v: unknown): Id | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

export function claudeImportOf(context: AgentRunContext): { deviceId: Id; sessionId: string } | null {
  const v = context['claudeImport'];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { deviceId, sessionId } = v as Record<string, unknown>;
  const device = uuidOrNull(deviceId);
  return device && typeof sessionId === 'string' && CLAUDE_SESSION_ID_RE.test(sessionId) ? { deviceId: device, sessionId } : null;
}

export class RunManager {
  readonly #d: RunManagerDeps;
  readonly #live = new Map<Id, LiveRun>();
  readonly #ios = new Map<Id, RunIO>();
  readonly #statusLocks = new Map<Id, Promise<unknown>>();
  readonly #coreRuns = new Map<Id, { sessionId: string | null; client: Hive5CoreClient }>();
  readonly #deviceRuns = new Set<Id>();
  readonly #runTools = new Map<Id, Promise<RunToolSet | null>>();
  readonly #usage: UsageRecorder;
  readonly #usageMeta = new Map<Id, Promise<{ input: TurnUsageInput; audience: Id[] } | null>>();
  readonly #activity = new Map<Id, { tracker: ActivityTracker; chain: Promise<void> }>();
  #closing = false;

  constructor(deps: RunManagerDeps) {
    this.#d = deps;
    this.#usage = new UsageRecorder(deps.ctx);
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

    const planFirst = await this.#planFirstFor(agent, context);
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

  async #planFirstFor(agent: AgentDetails, context: AgentRunContext): Promise<boolean> {
    const channelId = uuidOrNull(context.channelId);
    const channelDefault = channelId ? (await channelPlanFirst(this.#d.ctx.db, agent.orgId, channelId).catch(() => null))?.planFirst : null;
    const resolved = resolvePlanFirst({ requested: context.planFirst, channelDefault: channelDefault ?? null, agentDefault: agent.planFirst ?? false });
    if (!resolved.planFirst) return false;
    const support = planFirstSupport((await this.#d.providers.info()).find((p) => p.id === agent.provider));
    if (support.status === 'unsupported') {
      const where = resolved.from === 'channel' ? ' This conversation needs a plan before agents work; turn off "Plan first" in the conversation or choose another agent.' : '';
      throw new HttpError(400, 'plan_first_unsupported', `${support.reason}${where}`);
    }
    return true;
  }

  #permissionMode(live: LiveRun, otherwise: AgentPermissionMode): AgentPermissionMode {
    return live.planPhase === 'planning' ? 'read_only' : otherwise;
  }

  #planTools(live: LiveRun, agent: AgentDetails, io: RunIO, tools: ToolDefinition[]): ToolDefinition[] {
    if (live.planPhase === null) return tools;
    const guarded = guardToolsWhilePlanning(tools, () => live.planPhase === 'planning');
    return [...guarded, submitPlanTool((markdown, source) => this.#submitPlan(live, agent, io, markdown, source))];
  }

  async #submitPlan(live: LiveRun, agent: AgentDetails, io: RunIO, raw: unknown, source: RunPlanSource): Promise<{ ok: boolean; message: string }> {
    if (live.planPhase !== 'planning') return { ok: false, message: 'The plan of this run is already approved; carry it out.' };
    const markdown = normalizePlan(raw);
    if (!markdown) return { ok: false, message: 'The plan is empty; hand over the full plan in markdown.' };
    const plan = await createPlan(this.#d.ctx.db, { runId: live.runId, orgId: agent.orgId, agentId: agent.id, actingUserId: live.actingUserId, markdown, source });
    live.planSubmitted = plan;
    io.emit({ type: 'thinking', text: `The plan (version ${plan.version}) is waiting for a person to approve it.` });
    return { ok: true, message: PLAN_SUBMITTED_MESSAGE };
  }

  async emitPlan(plan: RunPlan): Promise<void> {
    const users = { users: [plan.actingUserId] };
    await this.#d.ctx.bus.emit('agent.plan.changed', { plan }, { audience: plan.chat ? [{ channel: plan.chat.channelId }, users] : users });
  }

  async #parkForPlan(live: LiveRun, agent: AgentDetails, io: RunIO, out: { providerSessionId?: string | null }): Promise<void> {
    const plan = live.planSubmitted!;
    live.planSubmitted = null;
    live.limitPausing = null;
    await this.#detachParked(live, out);
    await io.setStatus('blocked');
    await io.flush();
    await this.emitPlan(plan);
    await this.#notify(live.actingUserId, {
      kind: 'approval',
      title: sm('notify.planWaiting', { agent: agent.name }),
      body: sm('notify.planVersion', { version: plan.version, title: plan.title }),
      link: planNoticeLink(plan),
    });
  }

  async continuePlan(runId: Id, input: { phase: RunPlanPhase; prompt: string }): Promise<void> {
    const h = await this.#rehydrate(runId);
    if (!h || h.live.finished || h.run.status !== 'blocked' || h.live.session || h.live.execution) throw new HttpError(409, 'plan_not_waiting', sm('runNotWaitingDecisionAboutPlan'));
    const exhausted = await this.#payerExhausted(h.live, h.agent);
    if (exhausted) throw new HttpError(409, 'limit_exhausted', exhausted);
    h.live.planPhase = input.phase;
    await repo.updateRun(this.#d.ctx.db, runId, { planPhase: input.phase });
    await this.#resumeParked(h, input.prompt, input.phase === 'approved' ? 'Plan approved; the agent goes on with normal permissions.' : 'The agent is revising the plan (still read-only).');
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
          this.#noteLimits(live, event.limits);
        }
        if (event.type === 'usage') this.#recordUsage(live, agent.id, event.usage);
        live.push(event);
        void ctx.bus.emit('agent.run.event', { runId, agentId: agent.id, event }, { audience: { topic: `agent.run:${runId}` } });
        if (event.type === 'text_delta') return;
        const n = seq++;
        persistChain = persistChain.then(() => repo.insertRunEvent(ctx.db, runId, n, event)).catch((err: unknown) => ctx.log.warn({ err, runId }, 'persisting run event failed'));
        this.#trackActivity(runId, agent.id, n, event);
        if (event.type === 'tool_result' || event.type === 'usage') {
          void this.#atStepBoundary(live, agent);
          void this.#flowAtStepBoundary(live, agent);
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
    const exhausted = await this.#payerExhausted(live, agent);
    if (exhausted) {
      io.emit({ type: 'error', message: exhausted });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error: exhausted, usage: null }, options);
      return;
    }
    const first = live.planPhase === 'planning' ? { ...options, prompt: `${options.prompt}\n\n${PLAN_FIRST_INSTRUCTIONS}` } : options;
    if (run && run.runner.startsWith('device:')) return this.#executeOnDevice(live, agent, first, io);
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
    if (live.planSubmitted && !live.abort.signal.aborted) return this.#parkForPlan(live, agent, io, out);
    if (live.limitPausing && !live.abort.signal.aborted && out.status !== 'succeeded') return this.#park(live, agent, io, out);
    if (live.flowPausing && !live.abort.signal.aborted && out.status !== 'succeeded') return this.#park(live, agent, io, out, 'flow_budget');
    live.flowPausing = null;
    if (out.interrupted === 'restart' && !live.abort.signal.aborted && out.status !== 'succeeded') return this.#park(live, agent, io, out, 'restart');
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
    if (live.planPhase !== null) await this.#cancelPendingPlan(runId);
    this.#runTools.delete(runId);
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
    if (!this.serverAgents) {
      const error = runnerBlockedError('server_disabled', runQueue(options.context));
      io.emit({ type: 'error', message: error });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
      return;
    }
    const mode = this.#d.runtime ?? 'sdk';
    if (mode !== 'sdk' && this.#d.core && !options.cwd) {
      const client = await this.#d.core.ready();
      if (client && !coreSupportsProvider(client.hello.features, agent.provider)) return this.#executeOnSdk(live, agent, options, io);
      if (client) return this.#executeOnCore(live, agent, options, io, client);
      if (mode === 'core') {
        const error = 'Hive5 Core (the agent runtime on the server) is unavailable; try again in a moment.';
        io.emit({ type: 'error', message: error });
        await this.#finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
        return;
      }
    }
    return this.#executeOnSdk(live, agent, options, io);
  }

  async #payerExhausted(live: LiveRun, agent: AgentDetails): Promise<string | null> {
    const { ctx, providers } = this.#d;
    const provider = agent.provider || 'claude';
    const limits = (await providers.latestLimits([live.executorUserId], provider, { runId: live.runId }).catch(() => null))?.get(live.executorUserId) ?? null;
    const window = exhaustedLimitWindow(limits);
    if (!window) return null;
    const user = await ctx.identity.getUser(live.executorUserId).catch(() => null);
    const who = live.executorUserId === live.actingUserId ? 'Your limit' : `The executor limit (${user?.name || user?.email || 'another person'})`;
    const at = new Date(window.resetsAt).toLocaleString('en-GB', { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `${who} for ${providerLabel(provider)} is used up (${window.label}, resets ${at}). The agent runs on the limit of the person who called it; hand it off to someone with free limit ("Hand off…") or wait for the reset.`;
  }

  #noteLimits(live: LiveRun, limits: ProviderLimits): void {
    if (live.limitOverride) return;
    const hit = limitPauseWindow(limits);
    if (hit) live.limitHit = hit;
  }

  async #atStepBoundary(live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>): Promise<void> {
    if (!this.#d.ctx.config.modules.limitPause) return;
    const idle = () => live.limitOverride || live.limitPausing !== null || live.parked || live.finished || live.abort.signal.aborted;
    if (idle()) return;
    let hit = live.limitHit;
    if (!hit && Date.now() - live.limitCheckedAt >= LIMIT_CHECK_MS) {
      live.limitCheckedAt = Date.now();
      const limits = (await this.#d.providers.latestLimits([live.executorUserId], agent.provider || 'claude', { runId: live.runId }).catch(() => null))?.get(live.executorUserId) ?? null;
      hit = limitPauseWindow(limits);
    }
    if (!hit || idle()) return;
    live.limitPausing = hit;
    live.limitHit = null;
    this.#ios.get(live.runId)?.emit({ type: 'thinking', text: `The Claude limit (${hit.label}) reached ${Math.round(hit.usedPercent)}%; pausing the work after the finished step.` });
    await live.session?.interrupt().catch(() => {});
    await live.execution?.interrupt(`Paused at ${LIMIT_PAUSE_PERCENT}% of the limit`).catch(() => {});
  }

  async #flowAtStepBoundary(live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>): Promise<void> {
    const flows = this.#d.flowBudgets;
    const idle = () => live.noFlow || live.flowChecking || live.flowPausing !== null || live.limitPausing !== null || live.parked || live.finished || live.abort.signal.aborted;
    if (!flows || idle()) return;
    live.flowChecking = true;
    let verdict: Awaited<ReturnType<FlowBudgets['checkRun']>>;
    try {
      verdict = await flows.checkRun(live.runId, { payerId: live.executorUserId, provider: agent.provider || 'claude' });
    } catch (err) {
      this.#d.ctx.log.warn({ err, runId: live.runId }, 'checking the flow budget failed');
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
    this.#ios.get(live.runId)?.emit({ type: 'thinking', text: 'The flow reached its budget; pausing the work after the finished step.' });
    await live.session?.interrupt().catch(() => {});
    await live.execution?.interrupt('Paused at the flow budget').catch(() => {});
  }

  async #park(live: LiveRun, agent: AgentDetails, io: RunIO, out: { providerSessionId?: string | null }, reason: LimitPauseReason = 'limit'): Promise<void> {
    const { runId } = live;
    const flow = reason === 'flow_budget' ? live.flowPausing : null;
    const hit = reason === 'restart' ? RESTART_PAUSE_WINDOW : flow ? flowPauseWindow(flow.stop) : live.limitPausing!;
    live.limitPausing = null;
    live.flowPausing = null;
    await this.#detachParked(live, out);
    const parked: { pause?: LimitPause } = {};
    await io.setStatus('blocked', async (tx) => {
      parked.pause = await createPause(tx, { runId, orgId: agent.orgId, agentId: agent.id, payerId: live.executorUserId, actingUserId: live.actingUserId, window: hit, reason, flow });
    });
    let pause = parked.pause!;
    if (flow) {
      await this.#d.flowBudgets?.markRunParked(flow.flowId, flow.stop, runId).catch((err: unknown) => this.#d.ctx.log.warn({ err, runId }, 'parking the flow failed'));
      const first = flow.stop.hits[0];
      io.emit({ type: 'thinking', text: 'Paused at the flow budget. The work waits for a decision: continue with a larger budget, or end the flow.' });
      await io.flush();
      await this.emitPause(pause);
      for (const userId of new Set([live.executorUserId, live.actingUserId])) {
        await this.#notify(userId, { kind: 'approval', title: pauseTitleMessage(pause), body: first ? flowHitMessage(first) : pause.title, link: pauseNoticeLink(pause) });
      }
      return;
    }
    const longFlow = reason === 'limit' ? await getRunLongFlow(this.#d.ctx.db, runId).catch(() => null) : null;
    if (longFlow?.resumeAfterReset) {
      const at = pause.resetsAt ? new Date(new Date(pause.resetsAt).getTime() + AFTER_RESET_MS) : new Date(Date.now() + UNKNOWN_RESET_MS);
      pause = (await settlePause(this.#d.ctx.db, pause.id, 'scheduled', { by: longFlow.enabledBy, resumeAt: at.toISOString() })) ?? pause;
    }
    if (reason === 'restart') {
      io.emit({ type: 'thinking', text: 'Interrupted by a Hive5 restart. The work waits until you resume it ("Continue") or cancel it.' });
      await io.flush();
      await this.emitPause(pause);
      await this.#notify(live.actingUserId, { kind: 'approval', title: pauseTitleMessage(pause), body: pause.title, link: pauseNoticeLink(pause) });
      return;
    }
    io.emit({ type: 'thinking', text: `Paused at ${pause.usedPercent}% of the limit (${hit.label}). The work waits for a decision: continue now, hand it off or resume after the limit resets.` });
    await io.flush();
    await this.emitPause(pause);
    const own = live.executorUserId === live.actingUserId;
    for (const userId of new Set([live.actingUserId, live.executorUserId])) {
      await this.#notify(userId, {
        kind: 'approval',
        title: sm('notify.pausedAtLimit', { agent: agent.name, percent: pause.usedPercent }),
        body: own
          ? sm('notify.pausedAtLimitOwn', { window: hit.label, title: pause.title })
          : pause.payerName
            ? sm('notify.pausedAtLimitOf', { payer: pause.payerName, window: hit.label, title: pause.title })
            : sm('notify.pausedAtLimitExecutor', { window: hit.label, title: pause.title }),
        link: pauseNoticeLink(pause),
      });
    }
  }

  async #detachParked(live: LiveRun, out: { providerSessionId?: string | null }): Promise<void> {
    const { runId } = live;
    live.parked = true;
    live.session = null;
    live.execution = null;
    if (out.providerSessionId) await repo.updateRun(this.#d.ctx.db, runId, { providerSessionId: out.providerSessionId });
    this.#runTools.delete(runId);
    this.#deviceRuns.delete(runId);
    const core = this.#coreRuns.get(runId);
    if (core) {
      this.#coreRuns.delete(runId);
      this.#d.core?.unbind(runId);
      if (core.sessionId) void core.client.kill({ sessionId: core.sessionId }).catch(() => {});
    }
    await this.#d.approvals.cancelRun(runId).catch(() => {});
  }

  async #resumeParked(h: { live: LiveRun; agent: AgentDetails; run: NonNullable<Awaited<ReturnType<typeof repo.getRun>>>; io: RunIO }, prompt: string, note: string): Promise<void> {
    const { ctx } = this.#d;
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
    const exec = run.runner.startsWith('device:') ? this.#executeOnDevice(live, agent, options, io) : this.#executeOnServer(live, agent, options, io);
    void exec.catch((err: unknown) => ctx.log.error({ err, runId: live.runId }, 'continuing a parked run crashed'));
  }

  async #cancelPendingPlan(runId: Id): Promise<void> {
    const plan = await pendingPlanOf(this.#d.ctx.db, runId).catch(() => null);
    const settled = plan ? await settlePlan(this.#d.ctx.db, plan.id, 'cancelled', { by: null }).catch(() => null) : null;
    if (settled) await this.emitPlan(settled);
  }

  async announceRestartPauses(pauseIds: readonly Id[]): Promise<void> {
    for (const id of pauseIds) {
      const pause = await getPause(this.#d.ctx.db, id);
      if (!pause) continue;
      await this.emitPause(pause);
      await this.#notify(pause.actingUserId, { kind: 'approval', title: pauseTitleMessage(pause), body: pause.title, link: pauseNoticeLink(pause) });
    }
  }

  async emitPause(pause: LimitPause): Promise<void> {
    const users = { users: [...new Set([pause.actingUserId, pause.payerId])] };
    await this.#d.ctx.bus.emit('agent.limit_pause.changed', { pause }, { audience: pause.chat ? [{ channel: pause.chat.channelId }, users] : users });
  }

  async isParked(runId: Id): Promise<boolean> {
    const live = this.#live.get(runId);
    if (live) return live.parked && !live.finished;
    return (await openPauseOf(this.#d.ctx.db, runId)) !== null || (await pendingPlanOf(this.#d.ctx.db, runId)) !== null;
  }

  async continuePaused(runId: Id, mode: 'now' | 'reset', reason: LimitPauseReason = 'limit'): Promise<void> {
    const { ctx } = this.#d;
    const h = await this.#rehydrate(runId);
    if (!h || h.live.finished || h.run.status !== 'blocked' || h.live.session || h.live.execution) throw new HttpError(409, 'not_paused', sm('runNotPaused'));
    const { live, agent, run } = h;
    const exhausted = await this.#payerExhausted(live, agent);
    if (exhausted) throw new HttpError(409, 'limit_exhausted', exhausted);
    const [row] = await ctx.db<{ providerSessionId: string | null }[]>`SELECT provider_session_id FROM agent_runs WHERE id = ${runId}`;
    live.limitOverride = reason === 'limit' && mode === 'now';
    live.limitHit = null;
    live.limitCheckedAt = Date.now();
    const restart = reason === 'restart';
    if (reason === 'flow_budget') {
      live.limitOverride = false;
      const prompt = row?.providerSessionId ? FLOW_BUDGET_RESUME_PROMPT : `${run.prompt}\n\n(Note: ${FLOW_BUDGET_RESUME_PROMPT})`;
      await this.#resumeParked(h, prompt, 'Continuing the work with a larger flow budget.');
      return;
    }
    const prompt = row?.providerSessionId ? (restart ? RESTART_RESUME_PROMPT : LIMIT_RESUME_PROMPT) : restart ? restartRestartPrompt(run.prompt) : limitRestartPrompt(run.prompt);
    await this.#resumeParked(
      h,
      prompt,
      restart ? 'Continuing the work interrupted by a restart.' : mode === 'now' ? 'Continuing the work on the remaining limit.' : 'The limit reset; resuming the work.',
    );
  }

  async endPaused(runId: Id, reason: string): Promise<void> {
    const h = await this.#rehydrate(runId);
    if (!h || h.live.finished || FINISHED_STATUSES.has(h.run.status)) return;
    h.live.parked = false;
    h.live.cancelReason = reason;
    await this.#finalize(h.live, h.agent, h.io, { status: 'cancelled', result: null, error: reason, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
  }

  async resumeDuePauses(): Promise<number> {
    const { ctx } = this.#d;
    let resumed = 0;
    for (const due of await duePauses(ctx.db)) {
      const claimed = await settlePause(ctx.db, due.id, 'resumed', { by: null, from: ['scheduled'] });
      if (!claimed) continue;
      try {
        await this.continuePaused(due.runId, 'reset');
        await this.emitPause(claimed);
        resumed++;
      } catch (err) {
        if (err instanceof HttpError && err.code === 'limit_exhausted') {
          const again = await settlePause(ctx.db, due.id, 'scheduled', { by: null, resumeAt: new Date(Date.now() + RESUME_RETRY_MS).toISOString(), from: ['resumed'] });
          if (again) await this.emitPause(again);
        } else {
          ctx.log.warn({ err, runId: due.runId }, 'resuming a paused run failed');
          const gone = await settlePause(ctx.db, due.id, 'cancelled', { by: null, from: ['resumed'] });
          if (gone) await this.emitPause(gone);
        }
      }
    }
    return resumed;
  }

  #approvalRequester(live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id) {
    const { approvals } = this.#d;
    const { runId } = live;
    return async (input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown; externalId?: string | null }): Promise<ApprovalOutcome> => {
      const planning = live.planPhase === 'planning' && input.kind === 'tool';
      if (planning && input.tool === 'ExitPlanMode') return this.#exitPlanMode(live, agent, io, input.toolInput);
      const stop = await this.#stopCheck(live, agent, input);
      if (planning && !stop.stopRule) return this.#refuseWhilePlanning(io, input);
      if (!stop.stopRule && stop.fullAccess) return { approved: true, status: 'approved', comment: null, decidedBy: null };
      if (!stop.stopRule) {
        const auto = await this.#autoAllow(live, agent, io, actingUserId, input);
        if (auto) return auto;
        const granted = await this.#approvedOnce(live, agent, io, actingUserId, input);
        if (granted) return granted;
      }
      const refuse = await this.#refusal(live, agent, io, { kind: input.kind, stopRule: Boolean(stop.stopRule) });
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
              await this.#notify(actingUserId, { kind: 'approval', title: sm('notify.waitingDecision', { name: agent.name }), body: approval.title, link: `/agents/runs/${runId}` });
            },
          },
        );
      } finally {
        live.blocked -= 1;
        if (live.blocked === 0 && !live.abort.signal.aborted && !live.finished) await io.setStatus('running');
      }
    };
  }

  async #refusal(live: LiveRun, agent: AgentDetails, io: RunIO, input: { kind: 'tool' | 'request'; stopRule: boolean; askedAt?: number }) {
    const { ctx } = this.#d;
    return refusalFor(ctx.db, { runId: live.runId, ...input }, async (approval, waitedMs) => {
      await recordRefusal(ctx.db, approval, waitedMs);
      io.emit({
        type: 'thinking',
        text: `Nobody approved "${approval.title.slice(0, 200)}" within ${Math.round(waitedMs / 60_000)} minutes: refused ("refuse after 15 minutes and continue"); the agent looks for another way. "Approve and finish" is on the run page.`,
      });
      await this.#notify(approval.actingUserId, { kind: 'agent', title: sm('notify.toolRefused', { name: agent.name }), body: approval.title, link: `/agents/runs/${live.runId}` });
    }).catch((err: unknown) => {
      ctx.log.warn({ err, runId: live.runId }, 'reading the tool approval policy failed: waiting');
      return null;
    });
  }

  async #approvedOnce(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    actingUserId: Id,
    input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown; externalId?: string | null },
  ): Promise<ApprovalOutcome | null> {
    if (input.kind !== 'tool' || !input.tool) return null;
    const { db } = this.#d.ctx;
    const grant = await takeGrant(db, live.runId, { tool: input.tool, input: input.toolInput }).catch((err: unknown) => {
      this.#d.ctx.log.warn({ err, runId: live.runId }, 'checking "Approve and finish" failed: asking instead');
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

  async #exitPlanMode(live: LiveRun, agent: AgentDetails, io: RunIO, toolInput: unknown): Promise<ApprovalOutcome> {
    const text = exitPlanModeText(toolInput);
    const r = text ? await this.#submitPlan(live, agent, io, text, 'exit_plan_mode') : { ok: false, message: 'Give the full plan (markdown) in the `plan` argument or use the submit_plan tool.' };
    return { approved: false, status: 'rejected', comment: r.message, decidedBy: null };
  }

  #refuseWhilePlanning(io: RunIO, input: { title: string }): ApprovalOutcome {
    io.emit({ type: 'thinking', text: `Plan first: blocked "${input.title.slice(0, 200)}"; until the plan is approved the agent works read-only.` });
    return { approved: false, status: 'rejected', comment: PLAN_READ_ONLY_REFUSAL, decidedBy: null };
  }

  async #stopCheck(
    live: LiveRun,
    agent: AgentDetails,
    input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown },
  ): Promise<{ stopRule: StopRuleRef | null; fullAccess: boolean }> {
    const stopRules = this.#d.stopRules;
    if (!stopRules || input.kind !== 'tool' || !input.tool) return { stopRule: null, fullAccess: false };
    try {
      return await stopRules.check({ runId: live.runId, agentPermissions: agent.permissions, tool: input.tool, toolInput: input.toolInput, title: input.title, detail: input.detail });
    } catch (err) {
      this.#d.ctx.log.warn({ err, runId: live.runId }, 'stop rule check failed: asking instead');
      return { stopRule: null, fullAccess: false };
    }
  }

  async #autoAllow(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    actingUserId: Id,
    input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown; externalId?: string | null },
  ): Promise<ApprovalOutcome | null> {
    const rules = this.#d.rules;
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
        this.#d.ctx.log.warn({ err, runId: live.runId }, 'permission rule check failed: asking instead');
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

  async #executeOnSdk(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    const { ctx, providers, approvals } = this.#d;
    const { runId } = live;
    const { emit, setStatus } = io;

    let status: RunStatus = 'failed';
    let result: string | null = null;
    let error: string | null = null;
    let usage: TokenUsage | null = null;
    let session: ProviderSession | null = null;

    try {
      await setStatus('running');
      await repo.updateRun(ctx.db, runId, { runtime: 'sdk', sandbox: 'none' });
      const egress = await this.#egressFor(agent, options);
      if (egress && !egress.byDefault) throw new RunError(EGRESS_SDK_UNSUPPORTED);
      if (egress) emit({ type: 'thinking', text: EGRESS_DEFAULT_SDK });
      await this.#recordNetwork(runId, agent, options, false, emit);
      const account = await providers.serverStatus(live.executorUserId, agent.provider);
      if (!account.connected) {
        throw new RunError(
          account.error && account.error !== 'Soon'
            ? `${account.error}`
            : `${live.executorUserId === options.actingUserId ? 'The person starting the agent' : 'The executor'} has no connected ${providerLabel(agent.provider)} account; connect it in Settings → AI accounts.`,
        );
      }

      const workspace = await this.#workspace(agent, options, { live, io });
      if (workspace.note) emit({ type: 'thinking', text: `Workspace: ${workspace.note}` });
      await repo.updateRun(ctx.db, runId, { cwd: workspace.cwd, branch: workspace.branch, repoId: workspace.repoId ?? null });
      this.#activity.get(runId)?.tracker.setCwd(workspace.cwd);
      await this.#d.reviews?.beginRun(runId, workspace);
      const caps = this.#caps(options);

      const { found, missing } = await resolveSkills(agent.skills, { orgId: agent.orgId, marketplace: ctx.services.optional('marketplace'), catalogDir: ctx.config.catalogDir, log: ctx.log });
      const skills = await materializeSkills(workspace.cwd, found);
      if (missing.length) emit({ type: 'thinking', text: `Unavailable skills: ${missing.join(', ')}` });

      const requestApproval = this.#approvalRequester(live, agent, io, live.executorUserId);

      const toolContextBase = { orgId: agent.orgId, actingUserId: options.actingUserId, agentId: agent.id, runId, ...(options.context.projectId ? { projectId: options.context.projectId } : {}) };
      const modulesOff = await modulesOffIn(ctx, agent.orgId);
      const hiveTools = buildHiveTools({
        services: ctx.services,
        agent,
        orgId: agent.orgId,
        actingUserId: options.actingUserId,
        runId,
        context: options.context,
        capabilities: caps,
        ...this.#statusAndQuestionTools(agent, options, runId),
        ...(await this.#decisionTools(runId)),
        modulesOff,
        runProject: runProjectLoader(ctx, runId, agent.orgId),
        requestApproval: (r) => requestApproval({ kind: 'request', title: r.title, detail: r.detail }),
      });
      const apps = await loadAppTools(ctx, { orgId: agent.orgId, apps: agent.apps });
      for (const u of apps.unavailable) emit({ type: 'thinking', text: `App ${u.slug} unavailable: ${u.reason}` });
      const tools = this.#planTools(live, agent, io, [...hiveTools, ...this.#remoteAgentTools(agent.orgId, modulesOff), ...this.#canvasTools(agent, options, caps, modulesOff), ...apps.tools]);
      const input = await this.#attachmentInput(runId, options, workspace.cwd, false, emit);

      const systemPrompt = buildSystemPrompt(await this.#promptInput(agent, options, workspace, skills, tools, runId));
      const resumeSessionId = live.resumeSessionId ?? (await this.#resumeSession(agent, options, RUNNER_SERVER));
      const guards = await this.#guards(agent, options);

      const plugin = await providers.plugin(agent.provider);
      const userCtx = providers.userContext(live.executorUserId, agent.provider, live.abort.signal);
      session = await plugin.createSession(userCtx, {
        cwd: workspace.cwd,
        model: options.model ?? agent.model,
        systemPrompt,
        tools,
        toolContext: toolContextBase,
        permissionMode: this.#permissionMode(live, executorPermissionMode(agent.permissions, this.#caps(options), Boolean(this.#d.stopRules), agent.provider)),
        ...(live.planPhase === 'planning' ? { planMode: true, submitPlan: async (plan: string) => (await this.#submitPlan(live, agent, io, plan, 'exit_plan_mode')).message } : {}),
        ...(options.maxTurns ? { maxTurns: options.maxTurns } : {}),
        sandbox: agentSandbox(ctx.config, workspace),
        ...(workspace.env ? { env: workspace.env } : {}),
        requestApproval: async (r) => (await requestApproval({ kind: 'tool', title: r.title, detail: '', tool: r.tool, toolInput: r.input })).approved,
        ...(resumeSessionId ? { resumeSessionId } : {}),
        guards,
      });
      live.session = session;
      if (live.abort.signal.aborted) throw new RunError(live.cancelReason ?? 'Cancelled');

      const outcome = await new Promise<{ status: RunStatus; result: string | null; error: string | null }>((resolve, reject) => {
        new ServerRunner(session!, live.abort.signal)
          .start({ runId, prompt: withSuffix(options.prompt, input?.promptSuffix) } as RunnerJob, {
            event: (event) => {
              if (event.type === 'usage') usage = event.usage;
              emit(event);
            },
            done: (r) => resolve(r),
          })
          .catch(reject);
      });
      result = outcome.result;
      status = live.abort.signal.aborted ? 'cancelled' : outcome.status;
      error = status === 'cancelled' ? (live.cancelReason ?? 'Cancelled') : outcome.error;
      await repo.updateRun(ctx.db, runId, { providerSessionId: session.id });
    } catch (err) {
      if (live.abort.signal.aborted) {
        status = 'cancelled';
        error = live.cancelReason ?? 'Cancelled';
      } else {
        status = 'failed';
        error = err instanceof Error ? err.message : String(err);
        if (!(err instanceof RunError) && !(err instanceof HttpError) && !live.limitPausing) ctx.log.error({ err, runId }, 'agent run failed');
        if (!live.limitPausing) emit({ type: 'error', message: error });
      }
    } finally {
      await session?.close().catch(() => {});
      await approvals.cancelRun(runId).catch(() => {});
    }

    await this.#finalize(live, agent, io, { status, result, error, usage }, options);
  }

  async #buildRunTools(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    options: { actingUserId: Id; context: AgentRunContext },
  ): Promise<RunToolSet & { unavailable: { slug: string; reason: string }[] }> {
    const { ctx } = this.#d;
    const requestApproval = this.#approvalRequester(live, agent, io, live.executorUserId);
    const modulesOff = await modulesOffIn(ctx, agent.orgId);
    const hiveTools = buildHiveTools({
      services: ctx.services,
      agent,
      orgId: agent.orgId,
      actingUserId: options.actingUserId,
      runId: live.runId,
      context: options.context,
      capabilities: this.#caps(options),
      ...this.#statusAndQuestionTools(agent, options, live.runId),
      ...(await this.#decisionTools(live.runId)),
      modulesOff,
      runProject: runProjectLoader(ctx, live.runId, agent.orgId),
      requestApproval: (r) => requestApproval({ kind: 'request', title: r.title, detail: r.detail }),
    });
    const apps = await loadAppTools(ctx, { orgId: agent.orgId, apps: agent.apps });
    const context: ToolCallContext = {
      orgId: agent.orgId,
      actingUserId: options.actingUserId,
      agentId: agent.id,
      runId: live.runId,
      ...(options.context.projectId ? { projectId: options.context.projectId } : {}),
    };
    const tools = this.#planTools(live, agent, io, [
      ...hiveTools,
      ...this.#remoteAgentTools(agent.orgId, modulesOff),
      ...this.#canvasTools(agent, options, this.#caps(options), modulesOff),
      ...apps.tools,
    ]);
    return { tools, context, unavailable: apps.unavailable };
  }

  async #decisionTools(runId: Id): Promise<Pick<HiveToolsContext, 'decisionMode' | 'recordDecision'>> {
    const { ctx } = this.#d;
    const longFlow = await getRunLongFlow(ctx.db, runId);
    return { decisionMode: longFlow ? 'decide_and_report' : 'ask', recordDecision: (decision) => recordDecision(ctx, { runId, decision }) };
  }

  #statusAndQuestionTools(agent: AgentDetails, options: { actingUserId: Id; context: AgentRunContext }, runId: Id): Pick<HiveToolsContext, 'setStatusLine' | 'listOpenQuestions'> {
    const { ctx } = this.#d;
    const runChannelId = typeof options.context.channelId === 'string' ? options.context.channelId : null;
    return {
      setStatusLine: async (input) => {
        const line = await repo.setStatusLine(ctx.db, agent.id, { ...input, runId });
        const run = await repo.getRun(ctx.db, runId);
        const users = runParticipants(run ?? { actingUserId: options.actingUserId });
        await ctx.bus.emit('agent.status_line.changed', { agentId: agent.id, orgId: agent.orgId, statusLine: line }, { audience: { users } });
        return line;
      },
      listOpenQuestions: async (person) => {
        const defaultPerson = replyStylePerson(options.context.provenance, options.actingUserId) ?? options.actingUserId;
        const members = await ctx.identity.listMembers(agent.orgId);
        const q = person?.trim().toLowerCase().replace(/^@/, '') ?? '';
        const found =
          !q || q === 'me'
            ? members.find((m) => m.userId === defaultPerson)
            : (members.find((m) => m.userId === person || m.user.email.toLowerCase() === q) ??
              members.find((m) => m.user.name.toLowerCase() === q) ??
              members.find((m) => m.user.name.toLowerCase().startsWith(q)));
        if (!found) return { person: null, questions: [] };
        const questions = await listOpenQuestions(ctx, { orgId: agent.orgId, personId: found.userId, viewerId: options.actingUserId, runChannelId, limit: 20 });
        return { person: { id: found.userId, name: found.user.name }, questions };
      },
    };
  }

  #canvasTools(agent: AgentDetails, options: { actingUserId: Id; context: AgentRunContext }, caps: RunCapabilities, modulesOff: readonly string[]): ToolDefinition[] {
    if (modulesOff.includes('canvas')) return [];
    try {
      return (
        this.#d.ctx.services.optional('canvas')?.agentTools({
          orgId: agent.orgId,
          agentId: agent.id,
          actingUserId: options.actingUserId,
          channelId: options.context.channelId ?? null,
          onlyRunChannelOrPublic: !caps.postAnywhere,
        }) ?? []
      );
    } catch (err) {
      this.#d.ctx.log.warn({ err, orgId: agent.orgId }, 'canvas tools unavailable');
      return [];
    }
  }

  #remoteAgentTools(orgId: Id, modulesOff: readonly string[]): ToolDefinition[] {
    if (modulesOff.includes('a2a')) return [];
    try {
      return this.#d.ctx.services.optional('a2a')?.agentTools(orgId) ?? [];
    } catch (err) {
      this.#d.ctx.log.warn({ err, orgId }, 'remote agent tools unavailable');
      return [];
    }
  }

  async #attachmentInput(
    runId: Id,
    options: RunAgentOptions & { context: AgentRunContext },
    workspaceDir: string,
    supportsImages: boolean,
    emit: (e: AgentRunEvent) => void,
  ): Promise<RunInput | null> {
    const attachments = pendingAttachments(options);
    if (!attachments.length) return null;
    const files = this.#d.ctx.services.optional('files');
    if (!files) {
      emit({ type: 'thinking', text: `Attachments unavailable (no files module): ${attachments.map((a) => a.name).join(', ')}` });
      return null;
    }
    const input = await files.prepareRunInput({ attachments, runId, workspaceDir, supportsImages, skipIds: inlinedIds(options) });
    for (const sk of input.skipped) emit({ type: 'thinking', text: `Attachment ${sk.name} is unavailable (${sk.reason === 'not_found' ? 'deleted' : 'no working directory'})` });
    return input;
  }

  async toolsForRun(runId: Id): Promise<RunToolSet | null> {
    const cached = this.#runTools.get(runId);
    if (cached) return cached;
    const p = (async (): Promise<RunToolSet | null> => {
      const h = await this.#rehydrate(runId);
      if (!h || !['running', 'blocked', 'queued'].includes(h.run.status) || h.live.finished) return null;
      const set = await this.#buildRunTools(h.live, h.agent, h.io, { actingUserId: h.run.actingUserId, context: h.run.context });
      return { tools: set.tools, context: set.context };
    })();
    this.#runTools.set(runId, p);
    const set = await p.catch((err: unknown) => {
      this.#d.ctx.log.warn({ err, runId }, 'building run tools failed');
      return null;
    });
    if (!set) this.#runTools.delete(runId);
    return set;
  }

  async #egressFor(agent: AgentDetails, options: { context: AgentRunContext }, mcpUrls: string[] = [], onDevice = false): Promise<RunEgress | null> {
    const egress = this.#d.egress;
    const forced = onDevice && isUnattendedStart(options.context);
    if (!egress) {
      const defaults = { restricted: true, restrictedBy: null, entries: [], includeDefaults: true, allow: [], unmatchedRemovals: [] };
      return forced ? { network: egressNetworkPolicy(defaults, mcpUrls)!, byDefault: false } : null;
    }
    const ctxProject = options.context.projectId;
    const projectId = isUuid(ctxProject) ? ctxProject : ((await planRunRepo(this.#d.ctx, agent.orgId, options.context).catch(() => null))?.project.id ?? null);
    const eff = await egress.effectiveForAgent(agent.orgId, projectId, agent);
    if (forced && !eff.restricted) return { network: egressNetworkPolicy({ ...eff, restricted: true, includeDefaults: true }, mcpUrls)!, byDefault: false };
    const network = egressNetworkPolicy(eff, mcpUrls);
    return network ? { network, byDefault: forced ? false : eff.restrictedBy === 'default' } : null;
  }

  async #recordNetwork(runId: Id, agent: AgentDetails, options: { context: AgentRunContext }, applied: boolean, emit: (e: AgentRunEvent) => void, onDevice = false): Promise<void> {
    const egress = this.#d.egress;
    if (!egress) return;
    const ctx = this.#d.ctx;
    try {
      const ctxProject = options.context.projectId;
      const projectId = isUuid(ctxProject) ? ctxProject : ((await planRunRepo(ctx, agent.orgId, options.context).catch(() => null))?.project.id ?? null);
      const eff = await egress.effectiveForAgent(agent.orgId, projectId, agent);
      const forced = applied && onDevice && isUnattendedStart(options.context);
      const note = forced && (!eff.restricted || eff.access === 'full') ? FORCED_NETWORK_NOTE : agentNetworkNote(eff, applied);
      if (note) emit({ type: 'thinking', text: note });
      await repo.updateRun(ctx.db, runId, { network: agentRunNetwork(eff, applied, forced) });
    } catch (err) {
      ctx.log.warn({ err, runId }, 'could not record the network of a run');
    }
  }

  async #executeOnCore(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO, client: Hive5CoreClient): Promise<void> {
    const { ctx, providers } = this.#d;
    const core = this.#d.core!;
    const { runId } = live;
    try {
      await io.setStatus('running');
      await repo.updateRun(ctx.db, runId, { runtime: 'core' });
      const codex = agent.provider === 'codex';
      if (agent.provider !== 'claude' && !codex) throw new RunError(`Hive5 Core does not support the provider "${agent.provider}".`);
      const account = await providers.serverStatus(live.executorUserId, agent.provider);
      if (!account.connected) {
        throw new RunError(
          account.error && account.error !== 'Soon'
            ? account.error
            : `${live.executorUserId === options.actingUserId ? 'The person starting the agent' : 'The executor'} has no connected ${providerLabel(agent.provider)} account; connect it in Settings → AI accounts.`,
        );
      }

      const workspace = await this.#workspace(agent, options, { perUser: true, live, io });
      if (workspace.note) io.emit({ type: 'thinking', text: `Workspace: ${workspace.note}` });
      await repo.updateRun(ctx.db, runId, { cwd: workspace.cwd, branch: workspace.branch, repoId: workspace.repoId ?? null });
      this.#activity.get(runId)?.tracker.setCwd(workspace.cwd);
      await this.#d.reviews?.beginRun(runId, workspace);
      const stripped = await this.#d.workspaces.neutralizeClaudeSettings(workspace.cwd);
      if (stripped.length) io.emit({ type: 'thinking', text: `Skipped the Claude Code settings from the repository: ${stripped.join(', ')}` });

      const { found, missing } = await resolveSkills(agent.skills, { orgId: agent.orgId, marketplace: ctx.services.optional('marketplace'), catalogDir: ctx.config.catalogDir, log: ctx.log });
      const skills = await materializeSkills(workspace.cwd, found);
      if (missing.length) io.emit({ type: 'thinking', text: `Unavailable skills: ${missing.join(', ')}` });

      const set = await this.#buildRunTools(live, agent, io, { actingUserId: options.actingUserId, context: options.context });
      for (const u of set.unavailable) io.emit({ type: 'thinking', text: `App ${u.slug} unavailable: ${u.reason}` });
      this.#runTools.set(runId, Promise.resolve({ tools: set.tools, context: set.context }));

      const skillsPlugin = await prepareSkillsPlugin(workspace.cwd).catch((err: unknown) => {
        ctx.log.warn({ err, runId }, 'preparing the skills plugin failed');
        return null;
      });
      const input = await this.#attachmentInput(runId, options, workspace.cwd, true, io.emit);
      const skillHints = skills.map((sk, i) => ({ name: sk.name, description: `${sk.description} (instructions: .claude/skills/${found[i]?.slug ?? sk.name}/SKILL.md)` }));
      const systemPrompt = buildSystemPrompt(await this.#promptInput(agent, options, workspace, skillHints, set.tools, live.runId));
      const resumeSessionId = live.resumeSessionId ?? (await this.#resumeSession(agent, options, RUNNER_SERVER));
      const guards = await this.#guards(agent, options);
      const tokens = this.#d.tokens;
      if (!tokens) throw new Error('run tokens unavailable');
      const token = await tokens.issue(runId);
      const caps = client.contract?.capabilities;
      const egress = await this.#egressFor(agent, options, [runMcpUrls(ctx).local]);
      let network: EgressNetworkPolicy | null = egress?.network ?? null;
      if (egress && (!caps?.has('egress-proxy') || !caps.has('egress-mcp'))) {
        if (egress.byDefault) {
          network = null;
          io.emit({ type: 'thinking', text: EGRESS_DEFAULT_CORE_OLD });
        } else if (!caps?.has('egress-proxy')) {
          throw new RunError(EGRESS_CORE_TOO_OLD);
        } else {
          network = withoutMcpOrigins(egress.network);
        }
      }
      if (network) io.emit({ type: 'thinking', text: egressNote(network) });
      await this.#recordNetwork(runId, agent, options, network !== null, io.emit);
      const isolation = coreIsolation(live.executorUserId, coreIsolationConfig(ctx.config.moduleEnv), [], network ?? true);
      const configDir = providers.configDir(live.executorUserId, agent.provider);
      await mkdir(configDir, { recursive: true, mode: 0o700 });
      await chmod(dirname(configDir), 0o711).catch(() => {});

      this.#coreRuns.set(runId, { sessionId: null, client });
      this.#bindCore(live, agent, io, live.executorUserId, client, { sessionId: null, lastSeq: 0 });
      live.execution = {
        steer: async (text) => {
          const sid = this.#coreRuns.get(runId)?.sessionId;
          if (!sid) throw new HttpError(409, 'not_steerable', sm('agentSessionNotStartedYet'));
          await client.send({ sessionId: sid, text, mode: 'steer' });
        },
        interrupt: async (reason) => {
          const sid = this.#coreRuns.get(runId)?.sessionId;
          if (sid) await client.interrupt(sid, reason);
        },
      };
      const { session } = await client.startSession({
        kind: 'agent',
        name: `${agent.name}`.slice(0, 80),
        cwd: workspace.cwd,
        idempotencyKey: live.executionKey ?? runId,
        labels: {
          [CORE_LABELS.runId]: runId,
          [CORE_LABELS.agentId]: agent.id,
          [CORE_LABELS.orgId]: agent.orgId,
          [CORE_LABELS.userId]: live.executorUserId,
          [CORE_LABELS.source]: SERVER_SOURCE,
        },
        env: sessionEnv(workspace.env),
        isolation,
        agent: {
          prompt: withSuffix(options.prompt, input?.promptSuffix),
          ...(input?.images.length ? { attachments: input.images.map((im) => ({ name: im.name, mimeType: im.mediaType, dataBase64: im.dataBase64 })) } : {}),
          systemPrompt,
          systemPromptMode: 'append',
          ...(codex ? { provider: 'codex' as const, codexHome: configDir } : {}),
          ...((options.model ?? agent.model) ? { model: (options.model ?? agent.model)! } : {}),
          permissionMode: this.#permissionMode(live, executorPermissionMode(agent.permissions, this.#caps(options), Boolean(this.#d.stopRules), agent.provider)),
          allowedTools: readOnlyToolNames(set.tools),
          mcpServers: { [HIVE_MCP_SERVER]: { type: 'http', url: runMcpUrls(ctx).local, headers: { Authorization: `Bearer ${token.token}` } } },
          ...(resumeSessionId ? { resume: resumeSessionId } : {}),
          maxTurns: options.maxTurns ?? 60,
          ...(codex ? {} : { claudeConfigDir: configDir }),
          idleTimeoutSec: 0,
          settingSources: [],
          ...(skillsPlugin ? { pluginDirs: [skillsPlugin] } : {}),
          guards,
        },
      });
      const entry = this.#coreRuns.get(runId);
      if (entry) entry.sessionId = session.id;
      core.setSession(runId, session.id);
      await repo.updateRun(ctx.db, runId, { coreSessionId: session.id, sandbox: agentRunSandbox(session.isolation.sandbox) ?? 'none' });
      if (session.isolation.uid === null) ctx.log.info({ runId, sessionId: session.id }, 'hive5-core session runs without a separate system user (isolation unavailable)');
      if (live.abort.signal.aborted) await client.interrupt(session.id, live.cancelReason ?? 'Cancelled').catch(() => {});
    } catch (err) {
      this.#coreRuns.delete(runId);
      core.unbind(runId);
      live.execution = null;
      const cancelled = live.abort.signal.aborted;
      const error = cancelled ? (live.cancelReason ?? 'Cancelled') : err instanceof Error ? err.message : String(err);
      if (!cancelled) {
        if (!(err instanceof RunError) && !(err instanceof HttpError)) ctx.log.error({ err, runId }, 'hive5-core run failed to start');
        io.emit({ type: 'error', message: error });
      }
      await this.#d.approvals.cancelRun(runId).catch(() => {});
      await this.#finalize(live, agent, io, { status: cancelled ? 'cancelled' : 'failed', result: null, error, usage: null }, options);
    }
  }

  #bindCore(live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id, client: Hive5CoreClient, input: { sessionId: string | null; lastSeq: number }): CoreRunHandlers {
    const { ctx, approvals } = this.#d;
    const core = this.#d.core!;
    const { runId } = live;
    const requestApproval = this.#approvalRequester(live, agent, io, actingUserId);
    const asked = new Map<string, Id>();
    let usage: TokenUsage | null = null;

    const answer = async (requestId: string, outcome: ApprovalOutcome) => {
      const sessionId = this.#coreRuns.get(runId)?.sessionId;
      if (!sessionId || outcome.status === 'cancelled') return;
      await client
        .approve({
          sessionId,
          requestId,
          decision: outcome.approved ? 'allow' : 'deny',
          ...(outcome.approved
            ? {}
            : { message: outcome.agentMessage ?? (outcome.comment ? `The user refused: ${outcome.comment}` : 'The user did not allow this operation. Propose another solution or finish.') }),
          ...(outcome.decidedBy ? { decidedBy: `user:${outcome.decidedBy}` } : {}),
        })
        .catch((err: unknown) => ctx.log.warn({ err, runId, requestId }, 'sending approval decision to hive5-core failed'));
    };

    const handlers: CoreRunHandlers = {
      event: (event) => {
        if (event.type === 'usage') usage = event.usage;
        io.emit(event);
      },
      approval: (a: CoreApproval) => {
        if (asked.has(a.requestId)) return;
        asked.set(a.requestId, '');
        void (async () => {
          const [existing] = await ctx.db<{ id: Id; status: string; comment: string | null; decidedBy: Id | null }[]>`
            SELECT id, status, comment, decided_by FROM agent_approvals WHERE run_id = ${runId} AND external_id = ${a.requestId} ORDER BY created_at DESC LIMIT 1`;
          if (existing && existing.status !== 'pending') {
            if (existing.status !== 'cancelled')
              await answer(a.requestId, { approved: existing.status === 'approved', status: existing.status as ApprovalOutcome['status'], comment: existing.comment, decidedBy: existing.decidedBy });
            return;
          }
          let outcome: ApprovalOutcome;
          if (existing) {
            asked.set(a.requestId, existing.id);
            const row = await repo.getApproval(ctx.db, existing.id);
            if (!row) return;
            live.blocked += 1;
            try {
              if (live.status !== 'blocked') await io.setStatus('blocked');
              const refuse = await this.#refusal(live, agent, io, { kind: row.kind, stopRule: Boolean(row.stopRule), askedAt: new Date(row.createdAt).getTime() });
              outcome = await approvals.adopt(row, { signal: live.abort.signal, refuse });
            } finally {
              live.blocked -= 1;
              if (live.blocked === 0 && !live.abort.signal.aborted && !live.finished) await io.setStatus('running');
            }
          } else {
            outcome = await requestApproval({ kind: 'tool', title: a.title, detail: a.detail ?? '', tool: a.tool, toolInput: a.input, externalId: a.requestId });
          }
          await answer(a.requestId, outcome);
        })().catch((err: unknown) => ctx.log.error({ err, runId }, 'hive5-core approval failed'));
      },
      approvalResolved: (requestId, decision) => {
        if (decision !== 'cancelled') return;
        void (async () => {
          const rows = await ctx.db<{ id: Id }[]>`SELECT id FROM agent_approvals WHERE run_id = ${runId} AND external_id = ${requestId} AND status = 'pending'`;
          for (const r of rows) await approvals.cancel(r.id);
        })().catch(() => {});
      },
      done: (outcome) => {
        live.execution = null;
        const status: RunStatus = live.abort.signal.aborted && outcome.status !== 'succeeded' ? 'cancelled' : outcome.status;
        void (async () => {
          await approvals.cancelRun(runId).catch(() => {});
          if (outcome.claudeSessionId) await repo.updateRun(ctx.db, runId, { providerSessionId: outcome.claudeSessionId });
          if (status === 'failed' && outcome.error && !live.limitPausing) io.emit({ type: 'error', message: outcome.error });
          await this.#finalize(
            live,
            agent,
            io,
            {
              status,
              result: outcome.result,
              error: status === 'cancelled' ? (live.cancelReason ?? outcome.error ?? 'Cancelled') : status === 'failed' ? (outcome.error ?? 'Starting the agent failed') : null,
              usage: outcome.usage ?? usage,
              ...(outcome.claudeSessionId ? { providerSessionId: outcome.claudeSessionId } : {}),
              ...(outcome.interrupted ? { interrupted: outcome.interrupted } : {}),
            },
            { actingUserId, context: (await repo.getRun(ctx.db, runId))?.context ?? {} },
          );
        })().catch((err: unknown) => ctx.log.error({ err, runId }, 'finishing hive5-core run failed'));
      },
    };
    core.bind(runId, { sessionId: input.sessionId, lastSeq: input.lastSeq, handlers });
    return handlers;
  }

  async reattachCoreRuns(): Promise<Id[]> {
    const { ctx } = this.#d;
    const core = this.#d.core;
    if (!core || (this.#d.runtime ?? 'sdk') === 'sdk') return [];
    const rows = await activeCoreRuns(ctx.db);
    const client = await core.connect({ force: true });
    if (!client) {
      if (rows.length) ctx.log.warn({ runs: rows.length }, 'hive5-core unreachable on boot: its runs are failed');
      return [];
    }
    const kept: Id[] = [];
    for (const row of rows) {
      try {
        await this.#reattach(row, client);
        kept.push(row.id);
      } catch (err) {
        ctx.log.warn({ err, runId: row.id }, 're-attaching hive5-core run failed');
      }
    }
    await core.startSubscription();
    if (kept.length) {
      ctx.log.info({ runs: kept.length }, 're-attached hive5-core runs');
      void core.resync({ waitForReplayMs: 5000 }).catch((err: unknown) => ctx.log.warn({ err }, 'hive5-core resync failed'));
    }
    return kept;
  }

  async #reattach(row: CoreRunRow, client: Hive5CoreClient): Promise<void> {
    const h = await this.#rehydrate(row.id);
    if (!h) throw new Error('run not found');
    const { live, agent, io } = h;
    this.#coreRuns.set(row.id, { sessionId: row.coreSessionId, client });
    const handlers = this.#bindCore(live, agent, io, live.executorUserId, client, { sessionId: row.coreSessionId, lastSeq: row.coreLastSeq });
    live.execution = {
      steer: async (text) => {
        const sid = this.#coreRuns.get(row.id)?.sessionId;
        if (!sid) throw new HttpError(409, 'not_steerable', sm('agentSessionNotAvailable'));
        await client.send({ sessionId: sid, text, mode: 'steer' });
      },
      interrupt: async (reason) => {
        const sid = this.#coreRuns.get(row.id)?.sessionId;
        if (sid) await client.interrupt(sid, reason);
      },
    };
    for (const approval of await pendingExternalApprovals(this.#d.ctx.db, row.id)) {
      handlers.approval({
        requestId: approval.externalId,
        sessionId: row.coreSessionId ?? '',
        tool: approval.tool ?? '',
        input: approval.input,
        toolUseId: null,
        title: approval.title,
        detail: approval.detail || null,
        createdAt: approval.createdAt,
      });
    }
  }

  async #executeOnDevice(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    const { ctx } = this.#d;
    try {
      const run = await repo.getRun(ctx.db, live.runId);
      if (!run) return;
      const tools = buildHiveTools({
        services: ctx.services,
        agent,
        orgId: agent.orgId,
        actingUserId: options.actingUserId,
        runId: live.runId,
        context: options.context,
        capabilities: this.#caps(options),
        ...this.#statusAndQuestionTools(agent, options, live.runId),
        ...(await this.#decisionTools(live.runId)),
        modulesOff: await modulesOffIn(ctx, agent.orgId),
        requestApproval: async () => ({ status: 'cancelled', approved: false, comment: null, decidedBy: null }),
      });
      const route = await this.#deviceRoute(agent, options, live, io);
      if (live.abort.signal.aborted || live.finished) {
        await this.#finalize(live, agent, io, { status: 'cancelled', result: null, error: live.cancelReason ?? 'Cancelled', usage: null }, options);
        return;
      }
      if (route.note) io.emit({ type: 'thinking', text: route.note });
      const workspace: WorkspaceInfo = route.repo
        ? { cwd: `local repository ${route.repo.name} (${route.repo.slug}) on the device`, kind: 'custom', branch: null, repoId: route.repo.id }
        : route.project
          ? { cwd: 'local project repository on the device', kind: 'custom', branch: null }
          : { cwd: 'agent working directory on the device', kind: 'scratch', branch: null, ...(route.note ? { note: route.note } : {}) };
      const systemPrompt = buildSystemPrompt(await this.#promptInput(agent, options, workspace, [], this.#planTools(live, agent, io, tools), live.runId));
      const claudeImport = claudeImportOf(options.context);
      const resumeSessionId = live.resumeSessionId ?? (await this.#resumeSession(agent, options, run.runner)) ?? claudeImport?.sessionId ?? null;
      const project = route.project;
      const projectId = route.note ? null : (options.context.projectId ?? project?.id ?? null);
      const token = this.#d.tokens ? await this.#d.tokens.issue(live.runId) : null;
      const mcpUrl = runMcpUrls(ctx).public;
      const network = (await this.#egressFor(agent, options, token ? [mcpUrl] : [], true))?.network ?? null;
      const job: RunnerJob = {
        runId: live.runId,
        agentId: agent.id,
        orgId: agent.orgId,
        actingUserId: options.actingUserId,
        prompt: options.prompt,
        systemPrompt,
        provider: agent.provider,
        model: options.model ?? agent.model,
        permissionMode: this.#permissionMode(live, effectivePermissionMode(agent.permissions, this.#caps(options))),
        projectId,
        taskId: options.context.taskId ?? null,
        resumeSessionId,
        project: project
          ? {
              id: project.id,
              name: project.name,
              slug: project.slug,
              githubRepo: project.settings.githubRepo ?? null,
              defaultBranch: typeof project.settings.defaultBranch === 'string' ? project.settings.defaultBranch : null,
            }
          : null,
        ...(route.repo ? { repo: runnerJobRepo(route.repo) } : {}),
        workspace: options.context.workspace === 'none' || !project ? 'none' : 'task_worktree',
        mcp: token ? { url: mcpUrl, token: token.token, expiresAt: token.expiresAt } : null,
        attachments: this.#runAttachments(pendingAttachments(options)),
        maxTurns: options.maxTurns ?? 60,
        systemPromptMode: 'append',
        idempotencyKey: live.executionKey ?? live.runId,
        guards: await this.#guards(agent, options),
        ...(claudeImport ? { cwdSource: 'claude_session' as const } : {}),
        ...(network ? { network } : {}),
        resumeWindowMs: await this.#resumeWindowMs(live.executorUserId),
        ...(options.context.continuation?.session === 'same' ? { continuesRunId: options.context.continuation.runId } : {}),
        ...(await this.#privateConversation(options.context)),
      };
      await repo.updateRun(ctx.db, live.runId, { runnerJob: job, runtime: 'device', repoId: route.repo?.id ?? null });
      await this.#dispatch(live, agent, io, job, run.runner, options);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      ctx.log.error({ err, runId: live.runId }, 'device run preparation failed');
      io.emit({ type: 'error', message: error });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
    }
  }

  async #dispatch(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    job: RunnerJob,
    runnerTarget: string,
    options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext },
  ): Promise<boolean> {
    const { ctx } = this.#d;
    const deviceId = runnerTarget.startsWith('device:') ? runnerTarget.slice('device:'.length) : null;
    const runner = deviceId ? (ctx.services.optional('runners')?.deviceRunner(deviceId) ?? null) : null;
    if (!runner || !runner.isAvailable()) {
      if (live.status !== 'waiting_for_runner') {
        const queue = runQueue(options.context);
        await repo.setRunnerWaitUntil(ctx.db, live.runId, new Date(Date.now() + RUN_RUNNER_WAIT_MS[queue]));
        await io.setStatus('waiting_for_runner');
        io.emit({
          type: 'thinking',
          text: `The device is offline; the run starts when it is back online. It waits up to ${queue === 'workflow' ? '24 hours' : '30 minutes'}; meanwhile you can hand it off ("Hand off…").`,
        });
        await this.#notify(live.executorUserId, {
          kind: 'agent',
          title: sm('notify.waitingDevice', { agent: agent.name }),
          body: sm('notify.waitingDeviceBody'),
          link: `/agents/runs/${live.runId}`,
        });
      }
      return false;
    }
    if (deviceCannotRunRepo(job, ctx.services.optional('runners')?.supportsFeature(deviceId!, 'repo_paths') ?? false)) {
      const error = `The device has an older Hive5 Core version that does not know repository paths, and this run works in the repository ${job.repo!.name}. Update the Hive5 app on the device or move the run to the server.`;
      io.emit({ type: 'error', message: error });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
      return false;
    }
    if (job.network) {
      const supports = (f: 'egress_proxy' | 'egress_mcp') => ctx.services.optional('runners')?.supportsFeature(deviceId!, f) ?? false;
      const [proxy, mcp] = [supports('egress_proxy'), supports('egress_mcp')];
      if (!proxy || !mcp) {
        const byDefault = (await this.#egressFor(agent, options, [], true))?.byDefault ?? false;
        if (byDefault) {
          job = { ...job, network: null };
          io.emit({ type: 'thinking', text: EGRESS_DEFAULT_DEVICE_OLD });
        } else if (!proxy) {
          io.emit({ type: 'error', message: EGRESS_DEVICE_TOO_OLD });
          await this.#finalize(live, agent, io, { status: 'failed', result: null, error: EGRESS_DEVICE_TOO_OLD, usage: null }, options);
          return false;
        } else {
          job = { ...job, network: withoutMcpOrigins(job.network) };
        }
      }
      if (job.network) io.emit({ type: 'thinking', text: egressNote(job.network) });
    }
    await this.#recordNetwork(live.runId, agent, options, Boolean(job.network), io.emit, true);
    if (ctx.services.optional('runners')?.supportsFeature(deviceId!, 'resume_window') && job.resumeWindowMs) {
      await repo.setResumeWindow(ctx.db, live.runId, job.resumeWindowMs);
    } else {
      const { resumeWindowMs: _window, continuesRunId: _continues, ...older } = job;
      job = older;
    }
    if (job.privateConversation && !ctx.services.optional('runners')?.supportsFeature(deviceId!, 'private_retention')) {
      const { privateConversation: _private, ...older } = job;
      job = older;
    }
    await io.setStatus('running');
    const sink = this.#deviceSink(live, agent, io, options);
    const relays = (ctx.services.optional('runners')?.protocolOf(deviceId!) ?? 1) >= 2;
    const sent: RunnerJob =
      job.permissionMode === 'full' && relays ? { ...job, permissionMode: executorPermissionMode('full', { autoApproveTools: true }, Boolean(this.#d.stopRules), job.provider) } : job;
    live.execution = await runner.start(sent, sink);
    this.#deviceRuns.add(live.runId);
    return true;
  }

  #deviceSink(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext },
  ): ApprovalRelaySink & { progress(seq: number): void; isolation(info: { sandbox: AgentRunSandbox }): void; snapshot: NonNullable<RunnerSink['snapshot']> } {
    const { ctx } = this.#d;
    let usage: TokenUsage | null = null;
    let seqTimer: NodeJS.Timeout | null = null;
    let lastSeq = 0;
    const requestApproval = this.#approvalRequester(live, agent, io, live.executorUserId);
    return {
      event: (event) => {
        if (event.type === 'status' || event.type === 'done') return;
        if (event.type === 'usage') usage = event.usage;
        io.emit(event);
      },
      approval: async (req) => {
        const outcome = await requestApproval({ kind: 'tool', title: req.title, detail: req.detail ?? '', tool: req.tool, toolInput: req.input, externalId: req.requestId });
        return {
          decision: outcome.approved ? 'allow' : 'deny',
          message: outcome.approved
            ? null
            : (outcome.agentMessage ?? (outcome.comment ? `The user refused: ${outcome.comment}` : outcome.status === 'cancelled' ? 'Run interrupted' : 'The user did not allow this operation.')),
        };
      },
      isolation: ({ sandbox }) => {
        void repo.updateRun(ctx.db, live.runId, { sandbox }).catch((err: unknown) => ctx.log.warn({ err, runId: live.runId }, 'could not record the sandbox of a device run'));
      },
      snapshot: (info) => {
        void (this.#d.reviews?.beginDeviceRun(live.runId, info) ?? Promise.resolve()).catch((err: unknown) =>
          ctx.log.warn({ err, runId: live.runId }, 'could not record the snapshot of a device run'),
        );
      },
      progress: (seq) => {
        lastSeq = Math.max(lastSeq, seq);
        seqTimer ??= setTimeout(() => {
          seqTimer = null;
          void io
            .flush()
            .then(() => setCoreLastSeq(ctx.db, live.runId, lastSeq))
            .catch(() => {});
        }, 500);
        seqTimer.unref?.();
      },
      done: (r) => {
        live.execution = null;
        if (seqTimer) clearTimeout(seqTimer);
        const status = live.abort.signal.aborted && r.status !== 'succeeded' ? 'cancelled' : r.status;
        void (async () => {
          await io.flush();
          if (lastSeq) await setCoreLastSeq(ctx.db, live.runId, lastSeq).catch(() => {});
          await this.#d.approvals.cancelRun(live.runId).catch(() => {});
          await this.#finalize(
            live,
            agent,
            io,
            {
              status,
              result: r.result,
              error: status === 'cancelled' ? (live.cancelReason ?? r.error ?? 'Cancelled') : r.error,
              usage: (r as { usage?: TokenUsage | null }).usage ?? usage,
              ...(r.providerSessionId !== undefined ? { providerSessionId: r.providerSessionId } : {}),
              ...(r.interrupted ? { interrupted: r.interrupted } : {}),
            },
            options,
          );
        })().catch((err: unknown) => ctx.log.error({ err, runId: live.runId }, 'finishing device run failed'));
      },
    };
  }

  readonly #orphanDeviceRuns = new Set<Id>();

  async keepDeviceRuns(graceMs: number): Promise<Id[]> {
    const { ctx } = this.#d;
    const rows = await ctx.db<{ id: Id }[]>`
      SELECT id FROM agent_runs r WHERE runtime = 'device' AND status IN ('running', 'blocked')
        AND NOT EXISTS (SELECT 1 FROM agent_run_pauses p WHERE p.run_id = r.id AND p.status IN ('pending', 'scheduled'))
        AND NOT EXISTS (SELECT 1 FROM agent_run_plans pl WHERE pl.run_id = r.id AND pl.status = 'pending')`;
    if (!rows.length) return [];
    for (const r of rows) this.#orphanDeviceRuns.add(r.id);
    setTimeout(() => {
      for (const id of [...this.#orphanDeviceRuns]) {
        this.#orphanDeviceRuns.delete(id);
        void this.#failOrphan(id, 'The device did not resume the run after the server restart; start it again.').catch((err: unknown) => ctx.log.warn({ err, runId: id }, 'failing device run failed'));
      }
    }, graceMs).unref?.();
    return rows.map((r) => r.id);
  }

  async #failOrphan(runId: Id, error: string): Promise<void> {
    const h = await this.#rehydrate(runId);
    if (!h || h.live.finished || !['running', 'blocked'].includes(h.run.status)) return;
    await this.#d.approvals.cancelRun(runId).catch(() => {});
    await cancelPendingApprovals(this.#d.ctx, runId);
    h.io.emit({ type: 'error', message: error });
    await this.#finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
  }

  async adoptDeviceRun(input: { deviceId: Id; runId: Id }): Promise<{
    sink: ApprovalRelaySink;
    lastSeq: number;
    attach(execution: RunnerExecution): void;
    approvals: { requestId: string; tool: string; input: unknown; title: string; detail?: string }[];
  } | null> {
    if (!this.#orphanDeviceRuns.has(input.runId)) return null;
    const h = await this.#rehydrate(input.runId);
    if (!h || h.run.runner !== `device:${input.deviceId}` || !['running', 'blocked'].includes(h.run.status)) return null;
    this.#orphanDeviceRuns.delete(input.runId);
    const [row] = await this.#d.ctx.db<{ coreLastSeq: string | number }[]>`SELECT core_last_seq FROM agent_runs WHERE id = ${input.runId}`;
    const options = { actingUserId: h.run.actingUserId, context: h.run.context };
    const pending = await pendingExternalApprovals(this.#d.ctx.db, input.runId);
    await cancelPendingApprovals(this.#d.ctx, input.runId);
    h.io.emit({ type: 'thinking', text: 'The Hive5 server was restarted; the device resumed the run.' });
    return {
      sink: this.#deviceSink(h.live, h.agent, h.io, options),
      lastSeq: Number(row?.coreLastSeq ?? 0),
      attach: (execution) => {
        h.live.execution = execution;
        this.#deviceRuns.add(input.runId);
      },
      approvals: pending.map((a) => ({ requestId: a.externalId, tool: a.tool ?? '', input: a.input, title: a.title, ...(a.detail ? { detail: a.detail } : {}) })),
    };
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
    const fresh: RunnerJob = job.attachments?.length ? { ...job, attachments: this.#runAttachments(job.attachments.map((a) => ({ ...a, url: a.url.split('?')[0]! }))) } : job;
    return this.#dispatch(h.live, h.agent, h.io, fresh, target, options);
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

  #runAttachments(attachments: Attachment[]): RunnerJob['attachments'] {
    if (!attachments.length) return [];
    const files = this.#d.ctx.services.optional('files');
    return files ? files.toRunAttachments(attachments) : [];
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

  async #resumeWindowMs(payerId: Id): Promise<number> {
    const settings = await this.#d.ctx.identity.getSettings(payerId).catch(() => null);
    return RESUME_WINDOW_MS[runEndOf(settings).window];
  }

  async #privateConversation(context: AgentRunContext): Promise<Pick<RunnerJob, 'privateConversation'>> {
    const channelId = uuidOrNull(context.channelId);
    if (!channelId) return {};
    const chat = this.#d.ctx.services.optional('chat');
    const channel = chat ? await chat.getChannel(channelId).catch(() => null) : null;
    return !channel || channel.kind === 'dm' || channel.kind === 'group_dm' ? { privateConversation: { channelId } } : {};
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
