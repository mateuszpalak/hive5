import type { z } from 'zod';
import type { AuthorModel, ReviewerChoice, ReviewerSpec } from './code-review.ts';
import type { RunPayer } from './payer.ts';
import type { agentRunEventSchema } from './run-events.ts';
import type { AgentStatusLine } from './statuses.ts';
import type { StoredChatAppearance } from './chat-appearance.ts';
import type { OnboardingFlowState } from './onboarding-flow.ts';
import type { AgentNetworkSetting } from './agent-network.ts';

import type { GateRulesCard } from './gates.ts';
import type { WorkflowLongFlowDefault, WorkflowRunLongFlow } from './agent-decisions.ts';
import type { RunnerHold } from './run-where.ts';

export type Id = string;
export type IsoDate = string;
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export const ORG_ROLES = ['member', 'admin', 'owner'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export function roleAtLeast(role: OrgRole, required: OrgRole): boolean {
  return ORG_ROLES.indexOf(role) >= ORG_ROLES.indexOf(required);
}

export interface User {
  id: Id;
  email: string;
  name: string;
  avatarUrl: string | null;
  createdAt: IsoDate;
  title?: string;
  timezone?: string | null;
  statusEmoji?: string | null;
  statusText?: string;
  statusExpiresAt?: IsoDate | null;
  avatarCustom?: boolean;
}

export interface Org {
  id: Id;
  name: string;
  slug: string;
  createdAt: IsoDate;
}

export interface OrgWithRole extends Org {
  role: OrgRole;
}

export interface OrgMember {
  orgId: Id;
  userId: Id;
  role: OrgRole;
  joinedAt: IsoDate;
  user?: User;
}

export interface ProjectSettings {
  githubRepo?: string;
  defaultBranch?: string;
  linearTeamId?: string;
  linearProjectId?: string;
  sentryProject?: string;
  [key: string]: unknown;
}

export interface Project {
  id: Id;
  orgId: Id;
  name: string;
  slug: string;
  description: string;
  settings: ProjectSettings;
  createdAt: IsoDate;
  archivedAt: IsoDate | null;
}

export const PROJECT_REPO_ROLES = ['service', 'frontend', 'library', 'infra', 'docs', 'other'] as const;
export type ProjectRepoRole = (typeof PROJECT_REPO_ROLES)[number];

export const PROJECT_REPO_SOURCE_KINDS = ['github', 'url', 'path'] as const;
export type ProjectRepoSourceKind = (typeof PROJECT_REPO_SOURCE_KINDS)[number];

export interface ProjectRepo {
  id: Id;
  orgId: Id;
  projectId: Id;
  slug: string;
  name: string;
  role: ProjectRepoRole;
  description: string;
  sourceKind: ProjectRepoSourceKind;
  source: string;
  githubRepo: string | null;
  defaultBranch: string | null;
  sentryProject?: string | null;
  primary: boolean;
  position: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export type SessionClient = 'web' | 'desktop' | 'mobile' | 'api';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface UserSettings {
  theme?: ThemePreference;
  locale?: 'en' | 'pl' | 'system';
  currentOrgId?: Id;
  currentProjectId?: Id;
  notifications?: { mentions?: boolean; dms?: boolean; approvals?: boolean };
  notificationSound?: NotificationSoundSettings;
  previewFeatures?: Record<string, boolean>;
  agentReplyStyle?: 'simple' | 'technical';
  onboarding?: Record<Id, OnboardingState>;
  agentSetup?: Record<Id, AgentSetupState>;
  chatAppearance?: StoredChatAppearance;
  tasks?: { lastBoard?: Record<Id, Id | 'all'> };
  runEnd?: { mode?: 'end' | 'wait'; window?: '1h' | '24h' | '7d' };
  pinnedAgents?: Record<Id, Id[]>;
  lastSeenRelease?: string;
  onboardingFlow?: OnboardingFlowState;
  [key: string]: unknown;
}

export interface OnboardingState {
  dismissed?: boolean;
  resumed?: boolean;
}

export const AGENT_SETUP_STEPS = ['instructions', 'skills', 'apps', 'permissions', 'project', 'first-task'] as const;
export type AgentSetupStep = (typeof AGENT_SETUP_STEPS)[number];

export interface AgentSetupState {
  createdAt: IsoDate;
  done?: AgentSetupStep[];
  dismissed?: boolean;
  collapsed?: boolean;
}

export interface NotificationSoundSettings {
  enabled?: boolean;
  volume?: number;
  mentions?: boolean;
  dms?: boolean;
  decisions?: boolean;
  sent?: boolean;
  approved?: boolean;
  runDone?: boolean;
  errors?: boolean;
  handoffs?: boolean;
}

export const NOTIFICATION_SOUND_DEFAULTS: Required<NotificationSoundSettings> = {
  enabled: true,
  volume: 0.6,
  mentions: true,
  dms: true,
  decisions: true,
  sent: false,
  approved: true,
  runDone: true,
  errors: true,
  handoffs: true,
};

export interface Me {
  user: User;
  orgs: OrgWithRole[];
  settings: UserSettings;
}

export type Actor = { kind: 'user'; id: Id } | { kind: 'agent'; id: Id } | { kind: 'system'; id?: undefined };

export type PresenceStatus = 'online' | 'away' | 'offline';

export interface AuditEntry {
  id: Id;
  orgId: Id | null;
  actor: Actor;
  action: string;
  target: string | null;
  data: JsonObject;
  createdAt: IsoDate;
}

export type ChannelKind = 'public' | 'private' | 'dm' | 'group_dm';

export interface Channel {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  kind: ChannelKind;
  name: string;
  topic: string;
  createdBy: Id;
  createdAt: IsoDate;
  archivedAt: IsoDate | null;
  ephemeral?: boolean;
  ttlDays?: number | null;
  expiresAt?: IsoDate | null;
  lastActivityAt?: IsoDate | null;
  archiveReason?: ChannelArchiveReason | null;
  templateSlug?: string | null;
}

export type ChannelArchiveReason = 'manual' | 'ttl';

export type MemberKind = 'user' | 'agent';

export interface ChannelMember {
  channelId: Id;
  memberKind: MemberKind;
  memberId: Id;
  lastReadAt: IsoDate | null;
  joinedAt: IsoDate;
  notificationLevel?: ChannelNotificationLevel;
}

export type ChannelNotificationLevel = 'all' | 'mentions' | 'none';
export const CHANNEL_NOTIFICATION_LEVELS = ['all', 'mentions', 'none'] as const satisfies readonly ChannelNotificationLevel[];

export interface Mention {
  kind: MemberKind;
  id: Id;
  auto?: boolean;
}

export interface Reaction {
  emoji: string;
  userIds: Id[];
}

export interface Attachment {
  id: Id;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  sha256?: string | null;
  width?: number | null;
  height?: number | null;
  thumbnailUrl?: string | null;
}

export interface Message {
  id: Id;
  channelId: Id;
  threadId: Id | null;
  author: Actor;
  body: string;
  mentions: Mention[];
  reactions: Reaction[];
  attachments: Attachment[];
  replyCount: number;
  metadata: JsonObject;
  editedAt: IsoDate | null;
  deletedAt: IsoDate | null;
  createdAt: IsoDate;
  alsoSentToChannel?: boolean;
  conversationId?: Id | null;
}

export interface ChatConversation {
  id: Id;
  channelId: Id;
  title: string;
  titleSource: 'auto' | 'manual';
  createdBy: Id;
  createdAt: IsoDate;
  lastMessageAt: IsoDate | null;
  archivedAt: IsoDate | null;
  import?: ChatConversationImport | null;
}

export interface ChatConversationImport {
  source: 'claude_code';
  deviceId: Id;
  sessionId: string;
  title: string | null;
  projectPath: string | null;
  gitBranch: string | null;
  importedBy: Id;
  importedAt: IsoDate;
  messageCount: number;
  imported: number;
  truncated: boolean;
  continuedAt: IsoDate | null;
}

export interface ChatConversationSummary extends ChatConversation {
  hidden: boolean;
  lastReadAt: IsoDate | null;
  unread: number;
  mentions: number;
}

export interface Transcript {
  channelId: Id;
  threadId: Id | null;
  messages: Message[];
  markdown: string;
}

export type AgentStatus = 'working' | 'blocked' | 'done' | 'idle';
export type AgentPermissionMode = 'read_only' | 'ask_first' | 'full';
export type KnowledgeScopeRef = { kind: 'org' } | { kind: 'project'; projectId: Id };

export interface Agent {
  id: Id;
  orgId: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  description: string;
  persona: string;
  instructions: string;
  model: string;
  provider: string;
  skills: string[];
  apps: string[];
  permissions: AgentPermissionMode;
  knowledgeScope: KnowledgeScopeRef;
  authorId: Id | null;
  version: string;
  source: 'marketplace' | 'custom';
  status: AgentStatus;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  ownerId?: Id | null;
  invocationPolicy?: AgentInvocationPolicy;
  disabledAt?: IsoDate | null;
  statusLine?: AgentStatusLine | null;
  planFirst?: boolean;
  reviewModels?: ReviewerSpec[] | null;
  network?: AgentNetworkSetting;
}

export type AgentInvocationMode = 'owner' | 'allowlist' | 'channel_members' | 'nobody';
export const AGENT_INVOCATION_MODES = ['owner', 'allowlist', 'channel_members', 'nobody'] as const satisfies readonly AgentInvocationMode[];

export interface AgentInvocationPolicy {
  mode: AgentInvocationMode;
  allowlist: Id[];
}

export const DEFAULT_AGENT_INVOCATION_POLICY: AgentInvocationPolicy = { mode: 'channel_members', allowlist: [] };

export type RunStatus = 'queued' | 'running' | 'blocked' | 'waiting_for_runner' | 'succeeded' | 'failed' | 'cancelled';

export interface AgentRunContext {
  authorModels?: AuthorModel[];
  otherReviewers?: AuthorModel[];
  reviewer?: ReviewerChoice;
  projectId?: Id;
  taskId?: Id;
  workflowRunId?: Id;
  workflowNodeId?: string;
  automationId?: Id;
  channelId?: Id;
  threadId?: Id;
  transcript?: string;
  workspace?: 'task_worktree' | 'none';
  attachments?: Attachment[];
  inlinedAttachmentIds?: Id[];
  idempotencyKey?: string;
  provenance?: RunProvenance;
  runTitle?: string;
  planFirst?: boolean;
  repoId?: Id;
  continuation?: { runId: Id; session: 'same' | 'new' };
  waitForMe?: boolean;
  [key: string]: unknown;
}

export type RunTriggerKind = 'user' | 'schedule' | 'webhook' | 'event' | 'agent' | 'workflow';
export const RUN_TRIGGER_KINDS = ['user', 'schedule', 'webhook', 'event', 'agent', 'workflow'] as const satisfies readonly RunTriggerKind[];

export interface RunProvenance {
  kind: RunTriggerKind;
  actorId?: Id;
  sourceId?: string;
  onBehalfOfOwner: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

export interface AgentRun {
  id: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  executorUserId?: Id | null;
  status: RunStatus;
  prompt: string;
  context: AgentRunContext;
  result: string | null;
  error: string | null;
  usage: TokenUsage | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  provenance?: RunProvenance | null;
  payer?: RunPayer;
  projectId?: Id | null;
  privateView?: RunPrivateView;
}

export type RunPrivateView = 'usage' | 'status';

export type AgentRunEvent = z.infer<typeof agentRunEventSchema>;

export interface ProviderAccountStatus {
  provider: string;
  connected: boolean;
  account?: { email?: string; plan?: string; organization?: string };
  pendingLogin?: boolean;
  error?: string;
  checkedAt: IsoDate;
  source?: 'server' | 'devices';
  devices?: ProviderDeviceLogin[];
  serverLogin?: ProviderServerLogin;
}

export interface ProviderDeviceLogin {
  deviceId: Id;
  name: string;
  online: boolean;
  loggedIn: boolean | null;
  account?: { email?: string; plan?: string };
  error?: string;
  checkedAt: IsoDate | null;
}

export interface ProviderServerLogin {
  stored: boolean;
  allowed: boolean;
}

export interface ProviderLimitWindow {
  id: string;
  label: string;
  usedPercent: number | null;
  resetsAt: IsoDate | null;
}

export interface ProviderLimits {
  provider: string;
  windows: ProviderLimitWindow[];
  fetchedAt: IsoDate;
  stale: boolean;
  origin?: ProviderLimitsOrigin;
}

export type ProviderLimitsOrigin = { kind: 'device'; deviceId: Id; deviceName: string } | { kind: 'server' };

export interface ProviderLoginStart {
  loginId: string;
  url: string;
  instructions?: string;
  expiresAt: IsoDate;
  mode?: 'paste_code' | 'device_code';
  userCode?: string;
}

export const MARKETPLACE_KINDS = ['agent', 'skill', 'app', 'workflow', 'automation', 'guideline', 'provider', 'channel-template'] as const;
export type MarketplaceKind = (typeof MARKETPLACE_KINDS)[number];

export interface Installation {
  id: Id;
  orgId: Id;
  kind: MarketplaceKind;
  slug: string;
  version: string;
  enabled: boolean;
  settings: JsonObject;
  installedBy: Id;
  installedAt: IsoDate;
  updatedAt: IsoDate;
}

export interface CatalogItem {
  kind: MarketplaceKind;
  slug: string;
  name: string;
  description: string;
  author: string;
  icon: string | null;
  category: string;
  latestVersion: string;
  versions: string[];
  source: 'builtin' | 'org';
  installed: Installation | null;
  updateAvailable: boolean;
}

export const DEFAULT_TASK_COLUMNS = ['backlog', 'todo', 'in_progress', 'in_review', 'done'] as const;
export type TaskStatus = (typeof DEFAULT_TASK_COLUMNS)[number] | (string & {});
export type TaskPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export type TaskSourceKind = 'hive' | 'linear' | 'sentry' | 'github';

export interface TaskConversationContext {
  channelId: Id;
  messageId: Id;
  threadId: Id | null;
  transcript: string;
}

export interface TaskContext {
  conversation?: TaskConversationContext;
  [key: string]: unknown;
}

export type TaskLink = { kind: 'message'; channelId: Id; messageId: Id } | { kind: 'workflow_run'; runId: Id } | { kind: 'knowledge'; docId: Id } | { kind: 'url'; url: string; title?: string };

export interface Task {
  id: Id;
  orgId: Id;
  projectId: Id;
  boardId: Id;
  repoId: Id | null;
  number: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: Actor | null;
  labels: string[];
  source: { kind: TaskSourceKind; externalId?: string; url?: string };
  context: TaskContext;
  links: TaskLink[];
  position: number;
  createdBy: Actor;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  dueAt: IsoDate | null;
}

export interface CreateTaskInput {
  orgId: Id;
  projectId: Id;
  boardId?: Id;
  repoId?: Id | null;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee?: Actor | null;
  labels?: string[];
  source?: Task['source'];
  context?: TaskContext;
  links?: TaskLink[];
  dueAt?: IsoDate | null;
  startWorkflowId?: Id;
  startWorkflowProvenance?: RunProvenance;
  dedupeKey?: string;
}

export type UpdateTaskInput = Partial<Pick<Task, 'title' | 'description' | 'status' | 'priority' | 'assignee' | 'labels' | 'links' | 'position' | 'dueAt' | 'context' | 'boardId' | 'repoId'>>;

export type WorkflowNodeKind = 'start' | 'end' | 'agent' | 'approval' | 'condition' | 'action' | 'human_task' | 'decision';

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  label: string;
  position: { x: number; y: number };
  config: JsonObject;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  condition?: string;
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowDefinition {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  slug: string;
  name: string;
  description: string;
  version: number;
  graph: WorkflowGraph;
  source: 'marketplace' | 'custom';
  createdBy: Id | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  longFlow?: WorkflowLongFlowDefault | null;
  runWhere?: string | null;
}

export type WorkflowRunStatus = 'pending' | 'running' | 'blocked' | 'succeeded' | 'failed' | 'cancelled';
export type WorkflowStepStatus = 'pending' | 'running' | 'blocked' | 'needs_review' | 'succeeded' | 'failed' | 'skipped';
export const WORKFLOW_STEP_STATUSES = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'] as const satisfies readonly WorkflowStepStatus[];

export interface WorkflowStepReview {
  reason: string;
  requestedAt: IsoDate;
  decision?: 'accept' | 'reject' | 'retry';
  decidedBy?: Id;
  comment?: string;
  decidedAt?: IsoDate;
}

export function workflowStepIdempotencyKey(runId: Id, nodeId: string, attempt: number): string {
  return `${runId}:${nodeId}:${attempt}`;
}

export interface WorkflowStep {
  id: Id;
  runId: Id;
  nodeId: string;
  status: WorkflowStepStatus;
  attempt: number;
  input: JsonObject;
  output: JsonObject | null;
  log: string;
  error: string | null;
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  idempotencyKey?: string | null;
  review?: WorkflowStepReview | null;
  rules?: GateRulesCard | null;
}

export interface WorkflowRun {
  id: Id;
  workflowId: Id;
  workflowVersion: number;
  orgId: Id;
  projectId: Id | null;
  taskId: Id | null;
  status: WorkflowRunStatus;
  context: JsonObject;
  startedBy: Actor;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  steps: WorkflowStep[];
  idempotencyKey?: string | null;
  provenance?: RunProvenance | null;
  longFlow?: WorkflowRunLongFlow | null;
  flowId?: Id;
  revisionOf?: WorkflowRunRevision | null;
  revisions?: WorkflowRunRevisionRef[];
  deviceHold?: 'waiting' | 'blocked' | null;
  restricted?: boolean;
}

export interface WorkflowRunRevision {
  runId: Id;
  nodeId: string;
  key: string;
  previousKey: string | null;
  decisionId: Id | null;
  requestedBy: Id;
  comment: string | null;
}

export interface WorkflowRunRevisionRef {
  id: Id;
  nodeId: string;
  status: WorkflowRunStatus;
  startedAt: IsoDate;
}

export type ApprovalDecision = 'approve' | 'reject';

export type AutomationTrigger =
  | { kind: 'schedule'; cron: string; timezone?: string }
  | { kind: 'webhook'; source: string; event: string; filter?: JsonObject }
  | { kind: 'event'; event: string; filter?: JsonObject }
  | AutomationPollTrigger;

export interface AutomationPollTrigger {
  kind: 'poll';
  source: string;
  event: string;
  intervalSeconds: number;
  params?: JsonObject;
  dedupeKey?: string;
  filter?: JsonObject;
}

export const AUTOMATION_POLL_MIN_INTERVAL_SECONDS = 60;
export const AUTOMATION_POLL_MAX_INTERVAL_SECONDS = 7 * 24 * 3600;

export interface AutomationPollState {
  automationId: Id;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  cursor: string | null;
  lastError: string | null;
  failures: number;
}

export type AutomationAction =
  | { kind: 'run_agent'; agentId: Id; instruction: string }
  | { kind: 'run_workflow'; workflowId: Id; context?: JsonObject }
  | { kind: 'create_task'; projectId: Id; title: string; description?: string }
  | { kind: 'post_message'; channelId: Id; body: string };

export interface Automation {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  ownerId: Id;
  runWhere?: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  lastRunAt: IsoDate | null;
}

export interface AutomationRun {
  id: Id;
  automationId: Id;
  status: 'running' | 'succeeded' | 'failed' | 'no_changes' | 'waiting' | 'blocked';
  runnerHold?: RunnerHold | null;
  triggerPayload: JsonObject;
  idempotencyKey?: string | null;
  output: JsonObject | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  provenance?: RunProvenance | null;
}

export type KnowledgeScope = { kind: 'org'; orgId: Id } | { kind: 'project'; orgId: Id; projectId: Id } | { kind: 'user'; orgId: Id; userId: Id } | { kind: 'agent'; orgId: Id; agentId: Id };

export type KnowledgeDocType = 'note' | 'prd' | 'adr' | 'acceptance_criteria' | 'guideline' | 'artifact' | 'memory';

export interface KnowledgeDoc {
  id: Id;
  scope: KnowledgeScope;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  links: Id[];
  author: Actor;
  version: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface KnowledgeSearchHit {
  doc: KnowledgeDoc;
  snippet: string;
  rank: number;
  score?: number;
  matchedBy?: SearchRetriever[];
}

export type SearchMode = 'fulltext' | 'semantic' | 'hybrid';
export type SearchRetriever = 'fulltext' | 'semantic';
export const SEARCH_MODES = ['fulltext', 'semantic', 'hybrid'] as const satisfies readonly SearchMode[];

export interface MemoryItem {
  id: Id;
  orgId: Id;
  owner: { kind: 'user' | 'agent'; id: Id };
  content: string;
  tags: string[];
  createdAt: IsoDate;
  visibility?: MemoryVisibility;
  projectId?: Id | null;
  sourceRunId?: Id | null;
  pendingFor?: Id | null;
}

export type MemoryVisibility = 'owner' | 'team' | 'pending';

export type PendingMemoryChoice = 'team' | 'personal' | 'discard';
export const PENDING_MEMORY_CHOICES = ['team', 'personal', 'discard'] as const satisfies readonly PendingMemoryChoice[];

export type NotificationKind = 'mention' | 'dm' | 'approval' | 'task' | 'workflow' | 'agent' | 'system' | 'thread' | 'reminder';

export interface HiveNotification {
  id: Id;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string;
  createdAt: IsoDate;
  activeElsewhere?: boolean;
  activeClientIds?: string[];
}
