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
import type { QuickJudgeInput, QuickJudgeResult } from './quick-judge.ts';
import type { CodeFileContent, CodeSearchResult, MessageSearchHit } from './search.ts';
import type { TeamService } from './team.ts';
import type { DashboardService } from './dashboard.ts';
import type { InboxService } from './inbox.ts';
import type { FeaturesService } from './features.ts';
import type { ModulesService } from './org-modules.ts';
import type { OpenQuestion } from './statuses.ts';
import type { CanvasDocument, CanvasRevision, CanvasRevisionSummary, CanvasWriteResult } from './canvas.ts';
import type { ChatRemindersService } from './reminders.ts';
import type { ChatDecisionsService } from './decisions.ts';
import type { AgentsUsageService } from './agents-v3.ts';
import type { RunProvenance } from './domain.ts';
import type { CiChecksQuery, CiChecksResult, GateRulesCard } from './gates.ts';
import type { AssignAgentInput, ChannelSummary, CreateFromConversationInput, MoveTaskInput, TaskActivity, TaskBoard, TaskColumn, TaskComment, TaskFilter, WorkflowSummary } from './modules.ts';

export interface PostMessageInput {
  channelId: Id;
  author: Actor;
  body: string;
  threadId?: Id | null;
  metadata?: JsonObject;
  orgId?: Id;
  onBehalfOf?: Id;
  attachmentIds?: Id[];
  conversationId?: Id | null;
}

export interface ChatService {
  postMessage(input: PostMessageInput): Promise<Message>;
  getThreadTranscript(input: { messageId: Id; includeThread?: boolean }): Promise<Transcript>;
  getChannelUserIds(channelId: Id): Promise<Id[]>;
  ensureDirectChannel(input: { orgId: Id; members: { kind: 'user' | 'agent'; id: Id }[]; createdBy?: Id }): Promise<{ channelId: Id }>;
  getChannel(channelId: Id): Promise<Channel | null>;
  getMessage(messageId: Id): Promise<Message | null>;
  addMembers(channelId: Id, members: Mention[], actor: Actor): Promise<void>;
  canRead(userId: Id, channelId: Id): Promise<boolean>;
  canWrite(userId: Id, channelId: Id): Promise<boolean>;
  canManage?(userId: Id, channelId: Id): Promise<boolean>;
  listChannels(orgId: Id): Promise<ChannelSummary[]>;
  getAttachment(attachmentId: Id): Promise<StoredAttachment | null>;
  readAttachment(attachmentId: Id): Promise<{ attachment: StoredAttachment; data: Uint8Array } | null>;
  searchMessages?(input: { orgId: Id; userId: Id; query: string; mode?: SearchMode; channelId?: Id; limit?: number }): Promise<MessageSearchHit[]>;
  reminders?: ChatRemindersService;
  decisions?: ChatDecisionsService;
  agentQuestionsFor?(input: {
    orgId: Id;
    personId: Id;
    viewerId: Id;
    since: Date;
    answeredSince: Date;
    limit: number;
  }): Promise<(Omit<OpenQuestion, 'agentName' | 'kind'> & { kind: 'choice' | 'message' })[]>;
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
  importClaudeConversation(input: { orgId: Id; userId: Id; agentId: Id; deviceId: Id; transcript: ClaudeCliTranscript }): Promise<{ channelId: Id; conversationId: Id; imported: number }>;
}

export interface RunAgentOptions {
  prompt: string;
  actingUserId: Id;
  context?: AgentRunContext;
  cwd?: string;
  provider?: string;
  reviewer?: ReviewerSpec | null;
  model?: string;
  signal?: AbortSignal;
  attachments?: Attachment[];
  idempotencyKey?: string;
  runnerTarget?: string;
  maxTurns?: number;
  executorUserId?: Id;
  longFlow?: LongFlowRequest;
  approveOnce?: Id;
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
  provider?: string;
  model?: string | null;
  reviewer?: ReviewerChoice;
  events: AsyncIterable<AgentRunEvent>;
  onEvent(listener: (event: AgentRunEvent) => void): () => void;
  done: Promise<AgentRunResult>;
  cancel(reason?: string): Promise<void>;
}

export interface AgentsService {
  runAgent(agentId: Id, options: RunAgentOptions): Promise<AgentRunHandle>;
  getAgent(agentId: Id): Promise<Agent | null>;
  getAgentBySlug(orgId: Id, slug: string): Promise<Agent | null>;
  canReadRun(userId: Id, runId: Id): Promise<boolean>;
  listAgents(orgId: Id): Promise<Agent[]>;
  getRun(runId: Id): Promise<AgentRun | null>;
  cancelRun?(runId: Id, reason?: string): Promise<void>;
  eraseConversationRuns?(input: { orgId: Id; conversationId: Id }): Promise<{ runs: number }>;
  steerRun?(runId: Id, text: string, author: { id: Id; name: string }): Promise<void>;
  usage?: AgentsUsageService;
  quickJudge?(input: QuickJudgeInput): Promise<QuickJudgeResult>;
  proposeInstructionsChange?(input: { agentId: Id; runId: Id | null; actingUserId: Id; instructions: string; rationale: string }): Promise<{ proposalId: Id; ownerName: string | null }>;
  checkChain?(input: { orgId: Id; channelId: Id; chainId: Id; payerId: Id; triggerMessageId: Id; agentIds: Id[] }): Promise<{ allowed: boolean }>;
  getRunLongFlow?(runId: Id): Promise<RunLongFlow | null>;
  recordDecision?(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
  listDecisions?(query: { runId: Id } | { orgId: Id; flowId: Id }): Promise<AgentDecision[]>;
  checkFlowBudget?(input: { orgId: Id; flowId: Id; payerId: Id; budget: FlowBudget; providers?: string[]; workflowRunId?: Id | null; startingRuns?: number }): Promise<FlowBudgetCheck>;
  getFlowBudget?(flowId: Id): Promise<FlowBudgetState | null>;
}

export interface ProvidersService {
  list(): Promise<{ id: string; name: string; version: string; available: boolean }[]>;
  status(userId: Id, provider: string): Promise<ProviderAccountStatus>;
  startLogin(userId: Id, provider: string): Promise<ProviderLoginStart>;
  completeLogin(userId: Id, provider: string, input: { loginId: string; code: string }): Promise<ProviderAccountStatus>;
  logout(userId: Id, provider: string): Promise<void>;
  limits(userId: Id, provider: string, options?: { force?: boolean; deviceId?: Id }): Promise<ProviderLimits>;
  configDir(userId: Id, provider: string): string;
  recordLimits(userId: Id, provider: string, limits: ProviderLimits, origin?: { runId?: Id }): Promise<void>;
  removeServerLogin(userId: Id, provider: string): Promise<{ removed: boolean }>;
  latestLimits(userIds: Id[], provider: string, scope?: LimitsScope): Promise<Map<Id, ProviderLimits>>;
}

export interface LimitsScope {
  runId?: Id;
  deviceId?: Id;
}

export interface InstalledItem {
  installation: Installation;
  manifest: JsonObject;
  dir: string;
}

export interface MarketplaceService {
  list(input: { orgId: Id; kind?: MarketplaceKind; query?: string }): Promise<CatalogItem[]>;
  install(input: { orgId: Id; kind: MarketplaceKind; slug: string; version?: string; actingUserId: Id }): Promise<Installation>;
  uninstall(input: { orgId: Id; kind: MarketplaceKind; slug: string; actingUserId: Id }): Promise<void>;
  getInstalled(input: { orgId: Id; kind?: MarketplaceKind }): Promise<Installation[]>;
  getInstalledItem(input: { orgId: Id; kind: MarketplaceKind; slug: string }): Promise<InstalledItem | null>;
}

export interface TasksService {
  createTask(input: CreateTaskInput, actor: Actor): Promise<Task>;
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor): Promise<Task>;
  getTask(taskId: Id): Promise<Task | null>;
  listTasks(filter: TaskFilter): Promise<Task[]>;
  deleteTask(taskId: Id, actor: Actor): Promise<void>;
  moveTask(taskId: Id, input: MoveTaskInput, actor: Actor): Promise<Task>;
  listColumns(projectId: Id, boardId?: Id): Promise<TaskColumn[]>;
  listBoards(projectId: Id): Promise<TaskBoard[]>;
  addComment(taskId: Id, body: string, author: Actor, metadata?: JsonObject): Promise<TaskComment>;
  listComments(taskId: Id): Promise<TaskComment[]>;
  listActivity(taskId: Id): Promise<TaskActivity[]>;
  createFromConversation(input: CreateFromConversationInput, actor: Actor): Promise<Task>;
  assignToAgent(taskId: Id, input: AssignAgentInput, actor: Actor): Promise<{ task: Task; runId: Id | null }>;
  runWorkflow(taskId: Id, workflowId: Id, actor: Actor, opts?: { provenance?: RunProvenance }): Promise<{ task: Task; runId: Id }>;
  createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor): Promise<{ task: Task; reused: boolean }>;
  findTaskByDedupeKey(orgId: Id, key: string, opts?: { openOnly?: boolean }): Promise<Task | null>;
}

export interface StartWorkflowRunInput {
  workflowId: Id;
  orgId: Id;
  projectId?: Id | null;
  taskId?: Id | null;
  context?: JsonObject;
  startedBy: Actor;
  idempotencyKey?: string;
  provenance?: RunProvenance;
  longFlow?: { settings?: LongFlowSettingsInput; via: LongFlowRequestVia };
}

export interface StartWorkflowRevisionInput {
  runId: Id;
  nodeId: string;
  key: string;
  actingUserId: Id;
  via: LongFlowRequestVia;
  requestId: string;
  decisionId?: Id | null;
  comment?: string | null;
  stopRunning?: boolean;
}

export interface WorkflowRunRunningDetails {
  runIds: Id[];
  nodeId: string;
  nodeLabel: string;
}

export interface StartWorkflowRevisionResult {
  run: WorkflowRun;
  stoppedRunIds: Id[];
  replayed: boolean;
}

export interface WorkflowsService {
  startRun(input: StartWorkflowRunInput): Promise<WorkflowRun>;
  startRevision?(input: StartWorkflowRevisionInput): Promise<StartWorkflowRevisionResult>;
  approveGate(input: { runId: Id; nodeId: string; decision: ApprovalDecision; comment?: string; actingUserId: Id }): Promise<WorkflowRun>;
  reviewStep(input: { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; comment?: string; actingUserId: Id }): Promise<WorkflowRun>;
  getRun(runId: Id): Promise<WorkflowRun | null>;
  cancelRun(input: { runId: Id; actingUserId: Id | null; reason?: string }): Promise<WorkflowRun>;
  getDefinition(workflowId: Id): Promise<WorkflowDefinition | null>;
  getDefinitionBySlug(orgId: Id, slug: string): Promise<WorkflowDefinition | null>;
  listDefinitions(orgId: Id, projectId?: Id | null): Promise<WorkflowSummary[]>;
  listRuns(input: { orgId: Id; workflowId?: Id; taskId?: Id; status?: WorkflowRun['status']; limit?: number }): Promise<WorkflowRun[]>;
  handoffStep?(input: { runId: Id; nodeId: string; executorUserId: Id; runnerTarget?: string | null; maxTurns?: number | null; actingUserId: Id }): Promise<WorkflowRun>;
  decideGateAsAgent?(input: { runId: Id; nodeId: string; agentId: Id; decision: 'approve' | 'reject'; comment?: string; onBehalfOfOwner?: boolean }): Promise<WorkflowRun>;
  gateCardsForTask?(taskId: Id): Promise<{ runId: Id; nodeId: string; title: string; card: GateRulesCard }[]>;
}

export interface EmitTriggerInput {
  orgId: Id;
  kind: 'webhook' | 'event';
  source?: string;
  event: string;
  payload: JsonObject;
  idempotencyKey?: string;
}

export interface AutomationsService {
  emitTrigger(input: EmitTriggerInput): Promise<{ runIds: Id[] }>;
  githubAccess(orgId: Id, projectId: Id): Promise<{ repo: string | null; token: string | null }>;
  ciChecks?(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
}

export interface KnowledgeSearchInput {
  orgId: Id;
  query: string;
  viewer: Actor;
  scopes?: KnowledgeScope['kind'][];
  projectId?: Id;
  types?: KnowledgeDocType[];
  limit?: number;
  actingUserId?: Id;
  mode?: SearchMode;
  minScore?: number;
}

export interface KnowledgeWriteInput {
  id?: Id;
  scope: KnowledgeScope;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags?: string[];
  links?: Id[];
  author: Actor;
  expectedVersion?: number;
  message?: string;
  actingUserId?: Id;
}

export interface KnowledgeService {
  search(input: KnowledgeSearchInput): Promise<KnowledgeSearchHit[]>;
  write(input: KnowledgeWriteInput): Promise<KnowledgeDoc>;
  get(docId: Id): Promise<KnowledgeDoc | null>;
  readDoc(input: { docId: Id; viewer: Actor; actingUserId?: Id }): Promise<KnowledgeDoc | null>;
  forget(input: { orgId: Id; owner: { kind: 'user' | 'agent'; id: Id }; memoryId: Id; sharedOnly?: boolean }): Promise<boolean>;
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
  guidelinesFor(projectId: Id | null, orgId: Id): Promise<{ docs: KnowledgeDoc[]; text: string }>;
  searchCode?(input: CodeSearchInput): Promise<CodeSearchResult>;
  readCode?(input: CodeReadInput): Promise<CodeFileContent | null>;
}

export interface CodeSearchInput {
  orgId: Id;
  query: string;
  viewer: Actor;
  actingUserId?: Id;
  projectId?: Id;
  repoId?: Id;
  repo?: string;
  language?: string;
  pathPrefix?: string;
  limit?: number;
  mode?: SearchMode;
}

export interface CodeReadInput {
  orgId: Id;
  viewer: Actor;
  actingUserId?: Id;
  projectId?: Id;
  repoId?: Id;
  repo?: string;
  path: string;
  startLine?: number;
  endLine?: number;
}

export interface RunnersService {
  resolveDevice(userId: Id, orgId: Id, target: string): Promise<{ deviceId: Id; online: boolean } | null>;
  deviceRunner(deviceId: Id): Runner | null;
  preferredDeviceOf?(userId: Id, orgId: Id): Promise<Id | null>;
  onlineDeviceOf(userId: Id, orgId: Id): Promise<Id | null>;
  setOrphanHandler(handler: RunnerOrphanHandler | null): void;
  protocolOf(deviceId: Id): number | null;
  supportsFeature(deviceId: Id, feature: RunnerFeature): boolean;
  judge?(input: RunnerJudgeInput): Promise<RunnerJudgeOutcome>;
  providerLogins?(userId: Id, provider: string): Promise<ProviderDeviceLogin[]>;
  devicesOf?(userId: Id, orgId: Id): Promise<{ id: Id; name: string; online: boolean; myDevice: boolean }[]>;
  runRunnerDevices?(userId: Id, orgId: Id): Promise<RunRunnerDevice[]>;
  visibleDevices?(userId: Id, orgId: Id): Promise<{ id: Id; name: string; online: boolean; ownerId: Id }[]>;
  reviewGit?<T extends DeviceReviewOp>(deviceId: Id, request: T & { cwd: string }, timeoutMs?: number): Promise<DeviceReviewResult<T['op']>>;
  releaseRun?(deviceId: Id, runId: Id): boolean;
}

export interface A2AService {
  listRemoteAgents(orgId: Id): Promise<RemoteAgent[]>;
  getRemoteAgent(remoteAgentId: Id): Promise<RemoteAgent | null>;
  getRemoteAgentBySlug(orgId: Id, slug: string): Promise<RemoteAgent | null>;
  send(input: SendToRemoteAgentInput): Promise<RemoteAgentTask>;
  cancel(taskId: Id, actingUserId: Id): Promise<RemoteAgentTask>;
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
  a2a: A2AService;
  files: FilesService;
  team: TeamService;
  dashboard: DashboardService;
  inbox: InboxService;
  features: FeaturesService;
  modules: ModulesService;
  canvas: CanvasService;
}

export interface CanvasService {
  get(channelId: Id): Promise<CanvasDocument>;
  set(channelId: Id, input: { body: string; title?: string; expectedRevision: number }, actor: Actor): Promise<CanvasWriteResult>;
  append?(channelId: Id, input: { text: string; section?: string | null }, actor: Actor): Promise<CanvasDocument>;
  restore?(channelId: Id, input: { revision: number; expectedRevision: number }, actor: Actor): Promise<CanvasWriteResult>;
  listRevisions?(channelId: Id, opts?: { before?: number; limit?: number }): Promise<CanvasRevisionSummary[]>;
  getRevision?(channelId: Id, revision: number): Promise<CanvasRevision | null>;
}

export type HiveServiceName = keyof HiveServices & string;
