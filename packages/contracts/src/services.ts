import type { AgentDecision, AgentDecisionInput, FlowBudget, FlowBudgetCheck, FlowBudgetState, LongFlowRequest, LongFlowRequestVia, LongFlowSettingsInput, RunLongFlow } from './agent-decisions.ts';
import type {
  Actor,
  Agent,
  AgentRun,
  AgentRunContext,
  AgentRunEvent,
  ApprovalDecision,
  CatalogItem,
  CreateTaskInput,
  Id,
  Installation,
  JsonObject,
  KnowledgeDoc,
  KnowledgeDocType,
  KnowledgeScope,
  KnowledgeSearchHit,
  MarketplaceKind,
  MemoryItem,
  MemoryVisibility,
  Message,
  ProviderAccountStatus,
  ProviderDeviceLogin,
  ProviderLimits,
  ProviderLoginStart,
  RunStatus,
  Task,
  Transcript,
  UpdateTaskInput,
  WorkflowRun,
  Channel,
  Mention,
  WorkflowDefinition,
  SearchMode,
  Attachment,
} from './domain.ts';
import type { ReviewerChoice, ReviewerSpec } from './code-review.ts';
import type { ClaudeCliTranscript, Runner, RunnerFeature, RunnerJudgeInput, RunnerJudgeOutcome, RunnerOrphanHandler } from './runners.ts';
import type { RunRunnerDevice } from './run-runner.ts';
import type { DeviceReviewOp, DeviceReviewResult } from './device-review.ts';
import type { RemoteAgent, RemoteAgentMentionable, RemoteAgentTask, SendToRemoteAgentInput } from './a2a.ts';
import type { FilesService, StoredAttachment } from './attachments.ts';
import type { QuickJudgeInput, QuickJudgeResult } from './channel-router.ts';
import type { CodeFileContent, CodeSearchResult, MessageSearchHit } from './search.ts';
import type { TeamService } from './team.ts';
import type { DashboardService } from './dashboard.ts';
import type { InboxService } from './inbox.ts';
import type { FeaturesService } from './features.ts';
import type { OpenQuestion } from './statuses.ts';
import type { CanvasDocument, CanvasRevision, CanvasRevisionSummary, CanvasWriteResult } from './canvas.ts';
import type { ChatRemindersService } from './reminders.ts';
import type { ChatDecisionsService } from './decisions.ts';
import type { AgentsUsageService } from './agents-v3.ts';
import type { RunProvenance } from './domain.ts';
import type { CiChecksQuery, CiChecksResult, GateRulesCard } from './gates.ts';
import type {
  AssignAgentInput,
  ChannelBoard,
  ChannelSummary,
  CreateFromConversationInput,
  MoveTaskInput,
  TaskActivity,
  TaskBoard,
  TaskColumn,
  TaskComment,
  TaskFilter,
  WorkflowSummary,
} from './modules.ts';

/**
 * Cross-module service interfaces. A module provides its implementation during register():
 *
 *   ctx.services.provide('tasks', tasksService)
 *
 * and other modules use it lazily at call time (never at register time, the provider may
 * register later):
 *
 *   await ctx.services.tasks.createTask(...)
 *
 * Accessing a service that no module has provided throws `ServiceUnavailableError`;
 * use `ctx.services.optional('tasks')` when the dependency is optional.
 *
 * Modules can add methods/services with declaration merging (`declare module '@hive/contracts'`),
 * but must keep the methods declared here working.
 */

// ---------------------------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------------------------

export interface PostMessageInput {
  channelId: Id;
  author: Actor;
  body: string;
  /** root message id to reply in a thread */
  threadId?: Id | null;
  metadata?: JsonObject;
  /** the channel must belong to this org (callers acting for an org: automations, agents, workflows) */
  orgId?: Id;
  /**
   * user whose permissions apply when an agent/system message is posted for someone (automation
   * owner, acting user of an agent run, workflow starter): they must be able to write the channel.
   */
  onBehalfOf?: Id;
  /** v2: uploaded attachments (StoredAttachment ids of the same org, not yet posted) */
  attachmentIds?: Id[];
  /** PLQ-407: tab of a DM / group DM (null / absent = the main tab; thread replies follow their root) */
  conversationId?: Id | null;
}

export interface ChatService {
  postMessage(input: PostMessageInput): Promise<Message>;
  /** Transcript of a single message, or of the whole thread when the message is (or belongs to) a thread. */
  getThreadTranscript(input: { messageId: Id; includeThread?: boolean }): Promise<Transcript>;
  /** user ids (not agents) that are members of the channel; used for WS audiences */
  getChannelUserIds(channelId: Id): Promise<Id[]>;
  /** find or create a DM between a user and an agent/user */
  ensureDirectChannel(input: { orgId: Id; members: { kind: 'user' | 'agent'; id: Id }[]; createdBy?: Id }): Promise<{ channelId: Id }>;
  getChannel(channelId: Id): Promise<Channel | null>;
  getMessage(messageId: Id): Promise<Message | null>;
  /** add users/agents to a channel (idempotent); `actor` is recorded in the audit log */
  addMembers(channelId: Id, members: Mention[], actor: Actor): Promise<void>;
  /** can this user read the channel (public channel of their org, or member)? */
  canRead(userId: Id, channelId: Id): Promise<boolean>;
  /** can this user post in the channel (readable, not archived, member or public)? */
  canWrite(userId: Id, channelId: Id): Promise<boolean>;
  /** v3: channel owner or org admin (rename, archive, members, publishing the channel document) */
  canManage?(userId: Id, channelId: Id): Promise<boolean>;
  /** public and private (non-DM) channels of the org, for pickers */
  listChannels(orgId: Id): Promise<ChannelSummary[]>;
  /** v2: stored attachment (metadata); null when unknown */
  getAttachment(attachmentId: Id): Promise<StoredAttachment | null>;
  /** v2: read an attachment's bytes (agents: inline images / workspace files; device downloads) */
  readAttachment(attachmentId: Id): Promise<{ attachment: StoredAttachment; data: Uint8Array } | null>;
  /** v2: semantic / hybrid message search in channels the user can read */
  searchMessages?(input: { orgId: Id; userId: Id; query: string; mode?: SearchMode; channelId?: Id; limit?: number }): Promise<MessageSearchHit[]>;
  /** v3 (PLAN §15.1 p.2): the person's reminders */
  reminders?: ChatRemindersService;
  /** PLQ-432: decision requests (`request_decision`, `hive ask`) */
  decisions?: ChatDecisionsService;
  /**
   * U5: choice cards and "?" messages agents addressed to `personId` since `since` (answered ones only
   * when answered after `answeredSince`), newest first; only from conversations `viewerId` can read.
   */
  agentQuestionsFor?(input: {
    orgId: Id;
    personId: Id;
    viewerId: Id;
    since: Date;
    answeredSince: Date;
    limit: number;
  }): Promise<(Omit<OpenQuestion, 'agentName' | 'kind'> & { kind: 'choice' | 'message' })[]>;
  /**
   * v3: create a public/private channel as `userId` (owner), e.g. from a channel template
   * (PLAN §15.1 p.10) with an inactivity TTL (p.5). Same validation as POST /api/chat/channels.
   */
  createChannel?(input: {
    orgId: Id;
    userId: Id;
    name: string;
    kind: 'public' | 'private';
    topic?: string;
    projectId?: Id | null;
    members?: Mention[];
    ttlDays?: number | null;
    templateSlug?: string | null;
  }): Promise<Channel>;
  /**
   * PLQ-436: a new tab in the DM of `userId` with `agentId` holding a Claude Code CLI conversation
   * imported from the user's device: a read-only copy (no agent run starts) until the user
   * continues it.
   */
  importClaudeConversation(input: { orgId: Id; userId: Id; agentId: Id; deviceId: Id; transcript: ClaudeCliTranscript }): Promise<{ channelId: Id; conversationId: Id; imported: number }>;
}

// ---------------------------------------------------------------------------------------------
// agents
// ---------------------------------------------------------------------------------------------

export interface RunAgentOptions {
  prompt: string;
  /** user whose provider account (CLAUDE_CONFIG_DIR) and permissions are used */
  actingUserId: Id;
  context?: AgentRunContext;
  /** working directory (e.g. git worktree of the task); defaults to an agent scratch workspace */
  cwd?: string;
  /**
   * PLQ-539: provider for this run (e.g. `codex` for a Claude agent); default: the agent's
   * provider. Checked against the installed providers; the run, its limits and its usage then
   * count on this provider's account of the payer.
   */
  provider?: string;
  /**
   * PLQ-540 (D52): review with this reviewer instead of the agent's `reviewModels`; null = no
   * reviewer rule (the agent's own model). Ignored when `provider` or `model` is set (explicit
   * choices win). The resolved choice lands in `context.reviewer` and on the handle.
   */
  reviewer?: ReviewerSpec | null;
  /**
   * override model for this run; checked against the run provider's models (PLQ-539). Absent with
   * a `provider` other than the agent's: that provider's first (recommended) model.
   */
  model?: string;
  signal?: AbortSignal;
  /** v2: files given to the agent with the prompt (also copied into context.attachments) */
  attachments?: Attachment[];
  /** v2: a second runAgent with the same key (same agent) returns the existing run */
  idempotencyKey?: string;
  /**
   * v2 (PLAN §4a): where this run executes: `server` | `my-device` | `device:<id>`; overrides the
   * agent's default runner (workflow step, conversation, task, manual run). Device access is checked.
   */
  runnerTarget?: string;
  /** v2: cap of agent turns for this run (default: the runtime's default, 60) */
  maxTurns?: number;
  /**
   * v2 (PLAN §5a): member whose Claude account (and device / uid) executes the run after an
   * accepted handoff; `actingUserId` stays the requester (permissions, knowledge, results).
   * Only the handoff flow sets it.
   */
  executorUserId?: Id;
  /**
   * PLQ-561 (D57): start the run in "Decide and report" mode. Built only by routes from the
   * authenticated person (never from the run context, never by an agent tool); the run manager
   * checks `canEnableDecideAndReport` (the payer or an admin, app session) and refuses otherwise.
   * `{ settings: { mode: 'ask' } }` or absent: the default `ask` mode.
   */
  longFlow?: LongFlowRequest;
  /**
   * PLQ-561 part 8 (D57): "Approve and finish" of a refused tool call (`ToolRefusal.id`). Set only
   * by that route for the person who clicked; the run manager binds the refusal to the new run
   * (only when that person claimed it), and exactly that call is then allowed once in the run.
   */
  approveOnce?: Id;
  /**
   * PLQ-617 (D67 b1): a person's start by hand asked the run to "Wait for me" after it ends. Set
   * only by routes from the authenticated person; ignored for workflow and automation starts
   * (they always end by themselves).
   */
  waitForMe?: boolean;
}

export interface AgentRunResult {
  runId: Id;
  status: RunStatus;
  result: string | null;
  error: string | null;
}

export interface AgentRunHandle {
  runId: Id;
  agentId: Id;
  /** PLQ-539: the provider and model the run uses (absent on handles that don't know them) */
  provider?: string;
  model?: string | null;
  /** PLQ-540: how the reviewer model was chosen (runs with a reviewer rule only) */
  reviewer?: ReviewerChoice;
  /** live events; iterating after completion replays buffered events then ends */
  events: AsyncIterable<AgentRunEvent>;
  /** subscribe to events; returns unsubscribe */
  onEvent(listener: (event: AgentRunEvent) => void): () => void;
  /** resolves when the run finishes (never rejects; check status) */
  done: Promise<AgentRunResult>;
  cancel(reason?: string): Promise<void>;
}

export interface AgentsService {
  runAgent(agentId: Id, options: RunAgentOptions): Promise<AgentRunHandle>;
  getAgent(agentId: Id): Promise<Agent | null>;
  getAgentBySlug(orgId: Id, slug: string): Promise<Agent | null>;
  /**
   * May this user read the run's content (prompt, transcript, result)? Only its participants
   * (PLQ-607, D11): the acting user, the executor, the members of the DM it ran in, and people it
   * was shared with. Org admins and channel readers do not.
   */
  canReadRun(userId: Id, runId: Id): Promise<boolean>;
  listAgents(orgId: Id): Promise<Agent[]>;
  getRun(runId: Id): Promise<AgentRun | null>;
  /** v2: stop a run (handoff deadlines, executor stopping work on their account) */
  cancelRun?(runId: Id, reason?: string): Promise<void>;
  /**
   * idea F4: deliver a message to a run in progress (the agent sees it at its next step). Throws
   * (HTTP 409 `not_steerable`) when the run cannot take it: finished, not started yet, or an
   * in-process SDK run (turn based); the caller then queues the message for the next turn.
   */
  steerRun?(runId: Id, text: string, author: { id: Id; name: string }): Promise<void>;
  /** v3 (PLAN §15.1 p.8): per-turn token use and cost: dashboard and other modules */
  usage?: AgentsUsageService;
  /** the agent proposes new instructions for itself (hive tool `propose_instructions_change`); the owner decides */
  /**
   * Idea F3: one small, tool-less call on the provider's cheapest model, paid by `payerUserId`
   * (chat router scoring). Never falls back to another account.
   */
  quickJudge?(input: QuickJudgeInput): Promise<QuickJudgeResult>;
  proposeInstructionsChange?(input: { agentId: Id; runId: Id | null; actingUserId: Id; instructions: string; rationale: string }): Promise<{ proposalId: Id; ownerName: string | null }>;
  /**
   * F12: may these agents run now in this agent ↔ agent chain (agents mentioned by an agent reply)?
   * `allowed: false`: the chain used its allowance and waits for the payer (a brake card was posted);
   * "Continue" emits `agent.chain.continued` with the runs to start.
   */
  checkChain?(input: { orgId: Id; channelId: Id; chainId: Id; payerId: Id; triggerMessageId: Id; agentIds: Id[] }): Promise<{ allowed: boolean }>;
  /**
   * PLQ-561 (D57): the run's decision mode and its long-flow settings (null: `ask`, the default).
   */
  getRunLongFlow?(runId: Id): Promise<RunLongFlow | null>;
  /**
   * PLQ-561 (D57): record an agent decision of a decide-and-report run (the tools, the advisory
   * workflow node). Validated with `agentDecisionInputSchema`; refused (HTTP 409
   * `not_decide_and_report`) when the run is not in that mode, and (HTTP 400
   * `irreversible_decision`) for an `irreversible` choice, which waits for a person instead.
   * Emits `agent.decision.recorded`.
   */
  recordDecision?(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
  /** PLQ-561 (D57): agent decisions of one run, or of every run of a flow, oldest first (no access check: callers check) */
  listDecisions?(query: { runId: Id } | { orgId: Id; flowId: Id }): Promise<AgentDecision[]>;
  /**
   * PLQ-561 PR 7 (D57): may a decide-and-report flow start one more agent run? A workflow engine
   * asks before each agent step of a flow (`flowId` = the workflow run id), with the flow's budget
   * and the step's provider. When a limit is reached (or the flow is parked or ended) the answer is
   * `allowed: false`: the flow is parked (a `flow_budget` decision on the Dashboard for the payer,
   * `agent.flow_budget.changed`), the engine sets the workflow run `blocked`, and waits for
   * `agent.flow_budget.decided` (`continue`: start the step; `end`: end the run). The 95 % pause
   * (D19) stays as it is. The first call starts the flow's clock and window baselines.
   */
  checkFlowBudget?(input: { orgId: Id; flowId: Id; payerId: Id; budget: FlowBudget; providers?: string[]; workflowRunId?: Id | null; startingRuns?: number }): Promise<FlowBudgetCheck>;
  /** PLQ-561 PR 7: a flow's budget, use and stop (null: the flow never ran in decide-and-report mode) */
  getFlowBudget?(flowId: Id): Promise<FlowBudgetState | null>;
}

// ---------------------------------------------------------------------------------------------
// providers (Claude, later Codex): implemented by the agents module on top of provider plugins
// ---------------------------------------------------------------------------------------------

export interface ProvidersService {
  list(): Promise<{ id: string; name: string; version: string; available: boolean }[]>;
  status(userId: Id, provider: string): Promise<ProviderAccountStatus>;
  startLogin(userId: Id, provider: string): Promise<ProviderLoginStart>;
  completeLogin(userId: Id, provider: string, input: { loginId: string; code: string }): Promise<ProviderAccountStatus>;
  logout(userId: Id, provider: string): Promise<void>;
  limits(userId: Id, provider: string, options?: { force?: boolean }): Promise<ProviderLimits>;
  /** per-user config dir for the provider CLI (e.g. data/users/<id>/claude) */
  configDir(userId: Id, provider: string): string;
  /**
   * v2: limits pushed by a run (rate_limit events); merged into the user's latest limits and
   * persisted. PLQ-576: `origin.runId` names the run, so the reading says which device it came from.
   */
  recordLimits(userId: Id, provider: string, limits: ProviderLimits, origin?: { runId?: Id }): Promise<void>;
  /**
   * PLQ-576 (D60): delete the person's login stored on the server (`<HIVE_DATA_DIR>/users/<id>/<provider>`).
   * Works with and without the transitional server mode; `removed: false` when there was none.
   */
  removeServerLogin(userId: Id, provider: string): Promise<{ removed: boolean }>;
  /** v2: last known limits of these users (pulled or pushed; no CLI call): team limits view */
  latestLimits(userIds: Id[], provider: string): Promise<Map<Id, ProviderLimits>>;
}

// ---------------------------------------------------------------------------------------------
// marketplace
// ---------------------------------------------------------------------------------------------

export interface InstalledItem {
  installation: Installation;
  /** parsed manifest (see @hive/plugin-sdk manifestSchema) */
  manifest: JsonObject;
  /** absolute directory with the item's files (SKILL.md, agent.json, index.ts …) */
  dir: string;
}

export interface MarketplaceService {
  list(input: { orgId: Id; kind?: MarketplaceKind; query?: string }): Promise<CatalogItem[]>;
  install(input: { orgId: Id; kind: MarketplaceKind; slug: string; version?: string; actingUserId: Id }): Promise<Installation>;
  uninstall(input: { orgId: Id; kind: MarketplaceKind; slug: string; actingUserId: Id }): Promise<void>;
  getInstalled(input: { orgId: Id; kind?: MarketplaceKind }): Promise<Installation[]>;
  getInstalledItem(input: { orgId: Id; kind: MarketplaceKind; slug: string }): Promise<InstalledItem | null>;
}

// ---------------------------------------------------------------------------------------------
// tasks
// ---------------------------------------------------------------------------------------------

export interface TasksService {
  createTask(input: CreateTaskInput, actor: Actor): Promise<Task>;
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor): Promise<Task>;
  getTask(taskId: Id): Promise<Task | null>;
  listTasks(filter: TaskFilter): Promise<Task[]>;
  deleteTask(taskId: Id, actor: Actor): Promise<void>;
  moveTask(taskId: Id, input: MoveTaskInput, actor: Actor): Promise<Task>;
  /** columns of a board; without `boardId` the project's default board (D36) */
  listColumns(projectId: Id, boardId?: Id): Promise<TaskColumn[]>;
  /** D36: the project's boards in order (creates the default board on first access) */
  listBoards(projectId: Id): Promise<TaskBoard[]>;
  /** PLQ-459 (D36): the channel's default board, or null when it has none */
  getChannelBoard(channelId: Id): Promise<ChannelBoard | null>;
  addComment(taskId: Id, body: string, author: Actor, metadata?: JsonObject): Promise<TaskComment>;
  listComments(taskId: Id): Promise<TaskComment[]>;
  listActivity(taskId: Id): Promise<TaskActivity[]>;
  /** create a task whose context is the transcript of a chat message / thread (PLAN §3) */
  createFromConversation(input: CreateFromConversationInput, actor: Actor): Promise<Task>;
  /** assign the task to an agent and (optionally) run it with the task as context */
  assignToAgent(taskId: Id, input: AssignAgentInput, actor: Actor): Promise<{ task: Task; runId: Id | null }>;
  /** start a workflow run for the task */
  runWorkflow(taskId: Id, workflowId: Id, actor: Actor, opts?: { provenance?: RunProvenance }): Promise<{ task: Task; runId: Id }>;
  /** v2: create a task, or return the open task with the same `dedupeKey` (`reused: true`); race free */
  createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor): Promise<{ task: Task; reused: boolean }>;
  /** v2: latest task created with the key; `openOnly` skips tasks in a done column */
  findTaskByDedupeKey(orgId: Id, key: string, opts?: { openOnly?: boolean }): Promise<Task | null>;
}

// ---------------------------------------------------------------------------------------------
// workflows
// ---------------------------------------------------------------------------------------------

export interface StartWorkflowRunInput {
  workflowId: Id;
  orgId: Id;
  projectId?: Id | null;
  taskId?: Id | null;
  context?: JsonObject;
  startedBy: Actor;
  /** v2: a second start with the same key (same org) returns the existing run */
  idempotencyKey?: string;
  /**
   * v3 (PLAN §15.1 p.3b): why the run starts. Callers acting for a trigger (automations) pass
   * it; otherwise it is derived from `startedBy`. It can only lower authority, never raise it.
   */
  provenance?: RunProvenance;
  /**
   * PLQ-561 (D57): a person's start by hand. `via` is the client the person used (only `app`
   * may switch "Decide and report" on or keep the workflow's default on); `settings` is their
   * choice for this run (`{ mode: 'ask' }` switches the default off). Absent: the workflow's
   * default applies only to event / schedule / webhook starts the author set it for.
   */
  longFlow?: { settings?: LongFlowSettingsInput; via: LongFlowRequestVia };
}

/**
 * PLQ-561 part 6 (D57): a revision run from a decision point (`WorkflowsService.startRevision`).
 * The person who clicked "Change to…" starts it, so the payer follows the usual rule (D9: the
 * starter pays); only from the app (`via: 'app'`), never an API token or an agent.
 */
export interface StartWorkflowRevisionInput {
  /** the run whose decision point changes (a revision of a revision is fine) */
  runId: Id;
  /** the decision point */
  nodeId: string;
  /** the option to take there now */
  key: string;
  actingUserId: Id;
  via: LongFlowRequestVia;
  /** the click's idempotency key: the same key returns the same revision */
  requestId: string;
  /** the agent decision record that is changed */
  decisionId?: Id | null;
  comment?: string | null;
  /**
   * Stop the runs of the flow that still run (the original, an earlier revision) first. Two runs
   * of one flow never work at once (they share the task worktree): without it a running flow
   * answers 409 `workflow_run_running` (`WorkflowRunRunningDetails` in `error.details`).
   */
  stopRunning?: boolean;
}

/** `error.details` of 409 `workflow_run_running`. */
export interface WorkflowRunRunningDetails {
  /** the runs of the flow that still run */
  runIds: Id[];
  nodeId: string;
  /** the decision point's label ("Stop the current run and start the revision from step X?") */
  nodeLabel: string;
}

export interface StartWorkflowRevisionResult {
  run: WorkflowRun;
  /** runs stopped for it (`stopRunning`) */
  stoppedRunIds: Id[];
  /** true when this `requestId` already started the revision (the same run is returned) */
  replayed: boolean;
}

export interface WorkflowsService {
  startRun(input: StartWorkflowRunInput): Promise<WorkflowRun>;
  /** PLQ-561 part 6 (D57): a revision run from a decision point (see `StartWorkflowRevisionInput`) */
  startRevision?(input: StartWorkflowRevisionInput): Promise<StartWorkflowRevisionResult>;
  approveGate(input: { runId: Id; nodeId: string; decision: ApprovalDecision; comment?: string; actingUserId: Id }): Promise<WorkflowRun>;
  /** v2: decide a `needs_review` step (accept → continue, retry → run the step again, reject → fail) */
  reviewStep(input: { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; comment?: string; actingUserId: Id }): Promise<WorkflowRun>;
  getRun(runId: Id): Promise<WorkflowRun | null>;
  /** Stop a run: running agent steps are cancelled, gates closed. */
  cancelRun(input: { runId: Id; actingUserId: Id | null; reason?: string }): Promise<WorkflowRun>;
  getDefinition(workflowId: Id): Promise<WorkflowDefinition | null>;
  getDefinitionBySlug(orgId: Id, slug: string): Promise<WorkflowDefinition | null>;
  /** non-archived definitions of the org (global ones + the given project's when projectId is set) */
  listDefinitions(orgId: Id, projectId?: Id | null): Promise<WorkflowSummary[]>;
  listRuns(input: { orgId: Id; workflowId?: Id; taskId?: Id; status?: WorkflowRun['status']; limit?: number }): Promise<WorkflowRun[]>;
  /**
   * v2 (PLAN §5a): an agent step executes on another member's account from now on (accepted
   * handoff); a failed/cancelled run is retried right away so the step runs again.
   */
  handoffStep?(input: { runId: Id; nodeId: string; executorUserId: Id; runnerTarget?: string | null; maxTurns?: number | null; actingUserId: Id }): Promise<WorkflowRun>;
  /**
   * v3 (PLAN §15.1 p.3a): an agent's decision on a gate. Recorded as an opinion attributed to the
   * agent's owner; it never counts toward a required human approval, so it never passes the gate.
   */
  decideGateAsAgent?(input: {
    runId: Id;
    nodeId: string;
    agentId: Id;
    decision: 'approve' | 'reject';
    comment?: string;
    /** false: the opinion comes from a run without the owner's authority; not attributed to the owner (default true) */
    onBehalfOfOwner?: boolean;
  }): Promise<WorkflowRun>;
  /** v3 (p.12): rules cards of the open gates of runs linked to a task (task / PR context) */
  gateCardsForTask?(taskId: Id): Promise<{ runId: Id; nodeId: string; title: string; card: GateRulesCard }[]>;
}

// ---------------------------------------------------------------------------------------------
// automations
// ---------------------------------------------------------------------------------------------

export interface EmitTriggerInput {
  orgId: Id;
  kind: 'webhook' | 'event';
  /** webhook: integration source (github, sentry, linear); event: ignored */
  source?: string;
  /** webhook: e.g. pull_request.opened / issue.created; event: e.g. task.created */
  event: string;
  payload: JsonObject;
  /** v2: delivery id (webhook header) or poll item key; duplicates are ignored */
  idempotencyKey?: string;
}

export interface AutomationsService {
  /** Fire matching automations. Returns ids of started automation runs. */
  emitTrigger(input: EmitTriggerInput): Promise<{ runIds: Id[] }>;
  /**
   * GitHub access for coding work in a project: the repo mapped to it (Integracje → GitHub →
   * "Project repositories", or the project's githubRepo) and the org's token (server-side only).
   */
  githubAccess(orgId: Id, projectId: Id): Promise<{ repo: string | null; token: string | null }>;
  /**
   * v3 (PLAN §15.1 p.12): CI status (GitHub check runs + commit statuses) of a commit / PR, read
   * with the org's GitHub integration. `configured: false` when there is none.
   */
  ciChecks?(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
}

// ---------------------------------------------------------------------------------------------
// knowledge
// ---------------------------------------------------------------------------------------------

export interface KnowledgeSearchInput {
  orgId: Id;
  query: string;
  /** who is searching; results are filtered to scopes they may read */
  viewer: Actor;
  scopes?: KnowledgeScope['kind'][];
  projectId?: Id;
  types?: KnowledgeDocType[];
  limit?: number;
  /** agent searching on behalf of a user: that user's private documents are visible too */
  actingUserId?: Id;
  /**
   * v2: retrieval mode. Default: 'hybrid' (full-text + vectors, reciprocal rank fusion) when the
   * org has semantic search on and the model is ready, otherwise 'fulltext'.
   */
  mode?: SearchMode;
  /** v2: semantic/hybrid: minimum similarity 0..1 */
  minScore?: number;
}

export interface KnowledgeWriteInput {
  /** update when given, otherwise create */
  id?: Id;
  scope: KnowledgeScope;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags?: string[];
  links?: Id[];
  author: Actor;
  /** optimistic concurrency: reject with 409 when the stored version differs */
  expectedVersion?: number;
  /** short change description stored with the version */
  message?: string;
  /** agent writing on behalf of a user (may write that user's private docs) */
  actingUserId?: Id;
}

export interface KnowledgeService {
  search(input: KnowledgeSearchInput): Promise<KnowledgeSearchHit[]>;
  write(input: KnowledgeWriteInput): Promise<KnowledgeDoc>;
  get(docId: Id): Promise<KnowledgeDoc | null>;
  /** the document when `viewer` may read it, otherwise null (same as for an unknown id) */
  readDoc(input: { docId: Id; viewer: Actor; actingUserId?: Id }): Promise<KnowledgeDoc | null>;
  /** delete one of the owner's memories; `sharedOnly`: only a `team` memory. False when nothing was deleted. */
  forget(input: { orgId: Id; owner: { kind: 'user' | 'agent'; id: Id }; memoryId: Id; sharedOnly?: boolean }): Promise<boolean>;
  /**
   * Agent memories are shared with the team (`visibility: 'team'`) unless stated otherwise (PLQ-414).
   * PLQ-610: `projectId` / `sourceRunId` record where the memory came from; `pendingFor` stores an
   * agent memory as `pending` for that person to decide (a memory from a DM / group DM, D66).
   */
  remember(input: {
    orgId: Id;
    owner: { kind: 'user' | 'agent'; id: Id };
    content: string;
    tags?: string[];
    visibility?: MemoryVisibility;
    projectId?: Id | null;
    sourceRunId?: Id | null;
    pendingFor?: Id;
  }): Promise<MemoryItem>;
  /**
   * `sharedOnly`: only `team` memories (a run of someone other than the agent's owner, PLQ-414).
   * PLQ-610: `projectId` ranks that project's memories first (no filter); `pendingFor` also returns
   * the `pending` memories that person still has to decide (never anyone else's).
   */
  recall(input: {
    orgId: Id;
    owner: { kind: 'user' | 'agent'; id: Id };
    query?: string;
    limit?: number;
    mode?: SearchMode;
    sharedOnly?: boolean;
    projectId?: Id;
    pendingFor?: Id;
  }): Promise<MemoryItem[]>;
  /** org + project guidelines merged into one markdown block for agent instructions */
  guidelinesFor(projectId: Id | null, orgId: Id): Promise<{ docs: KnowledgeDoc[]; text: string }>;
  /**
   * Code index (Knowledge → Code): search the indexed files of the org's project repositories (only
   * repositories with code indexing switched on; PLQ-454: per repository).
   */
  searchCode?(input: CodeSearchInput): Promise<CodeSearchResult>;
  /** Lines of an indexed file at the indexed commit (null when the file is not in the index). */
  readCode?(input: CodeReadInput): Promise<CodeFileContent | null>;
}

export interface CodeSearchInput {
  orgId: Id;
  query: string;
  viewer: Actor;
  actingUserId?: Id;
  projectId?: Id;
  /** PLQ-454: only this repository (`project_repos.id`) */
  repoId?: Id;
  /**
   * PLQ-454: only this repository, by reference: its id, its slug (unique in `projectId`, or in
   * the org when no project is given) or its GitHub name (owner/name). Unknown or ambiguous → error.
   */
  repo?: string;
  /** language id as shown in the index (ts, python, go, rust, …) */
  language?: string;
  /** only files under this path (e.g. "apps/server/") */
  pathPrefix?: string;
  limit?: number;
  mode?: SearchMode;
}

export interface CodeReadInput {
  orgId: Id;
  viewer: Actor;
  actingUserId?: Id;
  /**
   * The file's project. PLQ-454: with only a project, the file is read from the project's primary
   * repository first, then from its other indexed repositories. At least one of `projectId`,
   * `repoId`, `repo` is required.
   */
  projectId?: Id;
  /** PLQ-454: the file's repository (`project_repos.id`) */
  repoId?: Id;
  /** PLQ-454: the file's repository by id, slug or GitHub name (see `CodeSearchInput.repo`) */
  repo?: string;
  path: string;
  /** 1-based, inclusive; default: the whole file (at most 400 lines are returned) */
  startLine?: number;
  endLine?: number;
}

// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// runners (PLAN §4a)
// ---------------------------------------------------------------------------------------------

export interface RunnersService {
  /**
   * Resolve a runner target for a user: `device:<id>` (one of their own devices) or `my-device`
   * (an online device of the user, else their most recently seen one). null = not their device /
   * none. D60 (c1): a device runs only its owner's runs; a share no longer counts.
   */
  resolveDevice(userId: Id, orgId: Id, target: string): Promise<{ deviceId: Id; online: boolean } | null>;
  /** the runner of a device (null when unknown/revoked); `isAvailable()` = connected now */
  deviceRunner(deviceId: Id): Runner | null;
  /** D60 (PLQ-573, d1): the person's preferred device in the org (`resolveRunRunner`'s `preferredDeviceId`); null = none */
  preferredDeviceOf?(userId: Id, orgId: Id): Promise<Id | null>;
  /** first online device of the user in the org, if any */
  onlineDeviceOf(userId: Id, orgId: Id): Promise<Id | null>;
  /**
   * Runs a device still reports after a server restart (unknown to this process) are offered to
   * this handler (the agents module): it adopts them (returns a sink) or returns null (abandon).
   */
  setOrphanHandler(handler: RunnerOrphanHandler | null): void;
  /** negotiated /ws/runner protocol of a connected device (null = offline) */
  protocolOf(deviceId: Id): number | null;
  /** PLQ-455: the connected device announced this runner feature in its hello (false when offline) */
  supportsFeature(deviceId: Id, feature: RunnerFeature): boolean;
  /**
   * PLQ-571 (D60 f2): one short tool-less model turn (router judge, workflow draft, review judge)
   * on an online device **the payer owns** (never a shared one), on that device's own provider
   * login. Never throws for an offline or outdated device: see `RunnerJudgeOutcome`.
   */
  judge?(input: RunnerJudgeInput): Promise<RunnerJudgeOutcome>;
  /**
   * PLQ-576 (D60): the user's own devices (every org, revoked ones left out) and what each last
   * reported about its `provider` login (`device.providers`, feature `provider_status`).
   */
  providerLogins?(userId: Id, provider: string): Promise<ProviderDeviceLogin[]>;
  /** v2: a user's own devices in the org (team limits: who is online) */
  devicesOf?(userId: Id, orgId: Id): Promise<{ id: Id; name: string; online: boolean; myDevice: boolean }[]>;
  /**
   * PLQ-574 (D60): the user's own devices in the org as `resolveRunRunner` inputs (online state,
   * sandbox switch, reported sandbox, network restriction), most recently seen first
   */
  runRunnerDevices?(userId: Id, orgId: Id): Promise<RunRunnerDevice[]>;
  /** v2: devices visible to the user (own + shared; admins: all): dashboard counters */
  visibleDevices?(userId: Id, orgId: Id): Promise<{ id: Id; name: string; online: boolean; ownerId: Id }[]>;
  /**
   * PLQ-572 (feature `result_snapshots`): a git operation of a result review in a repository on the
   * device. Resolves with the device's answer checked against `deviceReviewResultSchemas[op]`;
   * rejects when the device is offline, too old, does not answer in `timeoutMs` or reports an error.
   */
  reviewGit?<T extends DeviceReviewOp>(deviceId: Id, request: T & { cwd: string }, timeoutMs?: number): Promise<DeviceReviewResult<T['op']>>;
  /**
   * PLQ-617 (feature `resume_window`): "End": the run's resume window on the device ends now
   * (`run.release`). False when the device is offline or too old: the window then ends by itself.
   */
  releaseRun?(deviceId: Id, runId: Id): boolean;
}

// ---------------------------------------------------------------------------------------------
// a2a (v2): remote A2A agents of an org
// ---------------------------------------------------------------------------------------------

export interface A2AService {
  listRemoteAgents(orgId: Id): Promise<RemoteAgent[]>;
  getRemoteAgent(remoteAgentId: Id): Promise<RemoteAgent | null>;
  getRemoteAgentBySlug(orgId: Id, slug: string): Promise<RemoteAgent | null>;
  /** send a message and wait for the task to reach a terminal or input-required state */
  send(input: SendToRemoteAgentInput): Promise<RemoteAgentTask>;
  cancel(taskId: Id, actingUserId: Id): Promise<RemoteAgentTask>;
  /** enabled remote agents of the org, for chat mentions and workflow pickers */
  mentionables(orgId: Id): Promise<RemoteAgentMentionable[]>;
}

export interface HiveServices {
  chat: ChatService;
  agents: AgentsService;
  providers: ProvidersService;
  marketplace: MarketplaceService;
  tasks: TasksService;
  workflows: WorkflowsService;
  automations: AutomationsService;
  knowledge: KnowledgeService;
  runners: RunnersService;
  /** v2, optional: use ctx.services.optional('a2a') */
  a2a: A2AService;
  /** v2: files module (uploads, signed links, agent run input); optional: ctx.services.optional('files') */
  files: FilesService;
  /** v2: PLAN §5a team limits & handoffs; optional */
  team: TeamService;
  /** v2, PLAN §14 dashboard: modules register what they contribute; optional */
  dashboard: DashboardService;
  /** v3: PLAN §15.1 p.9 inbox (provided by the dashboard module); optional */
  inbox: InboxService;
  /** v3: PLAN §15.1 p.7 preview features (provided by core, always present) */
  features: FeaturesService;
  /** v3: PLAN §15.1 p.11 channel canvas (canvas module); optional */
  canvas: CanvasService;
}

/** v3: channel document used by other modules (chat templates, agent MCP tools). */
export interface CanvasService {
  /** the channel's canvas (an empty revision-0 document when never written) */
  get(channelId: Id): Promise<CanvasDocument>;
  /** write with optimistic concurrency; a stale `expectedRevision` returns `{ ok: false, conflict }` */
  set(channelId: Id, input: { body: string; title?: string; expectedRevision: number }, actor: Actor): Promise<CanvasWriteResult>;
  /** append markdown at the end (or at the end of a section heading); atomic, no revision needed */
  append?(channelId: Id, input: { text: string; section?: string | null }, actor: Actor): Promise<CanvasDocument>;
  /** write an older revision again as a new revision */
  restore?(channelId: Id, input: { revision: number; expectedRevision: number }, actor: Actor): Promise<CanvasWriteResult>;
  listRevisions?(channelId: Id, opts?: { before?: number; limit?: number }): Promise<CanvasRevisionSummary[]>;
  getRevision?(channelId: Id, revision: number): Promise<CanvasRevision | null>;
  // agentTools(input: CanvasAgentToolsInput): ToolDefinition[] is added by the canvas module
  // (tool definitions come from @hive/plugin-sdk, which contracts does not depend on)
}

export type HiveServiceName = keyof HiveServices & string;
