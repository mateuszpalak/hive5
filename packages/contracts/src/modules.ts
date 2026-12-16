import type { Actor } from './identity.ts';
import type { Agent } from './agents.ts';
import type { AgentRun, AgentRunEvent, RunStatus } from './runs.ts';
import type { Channel } from './chat.ts';
import type { Id, IsoDate, JsonObject } from './primitives.ts';
import type { ProviderLimits } from './providers.ts';
import type { Task } from './tasks.ts';
import type { AgentGuardSettings, UsageTotals } from './agents-v3.ts';
import type { ApprovalRisk } from './approval-risk.ts';
import type { RunPlanPhase } from './plan-first.ts';
import type { RunRunnerWaitReason } from './run-runner.ts';
import type { AgentRunNetwork } from './agent-network.ts';
import type { StopRuleRef } from './stop-rules.ts';

export interface AgentDetails extends Agent {
  traits: string[];
  runnerTarget: string;
  sourceSlug: string | null;
  statusReason: string | null;
  statusRunId: Id | null;
  turn: number;
  lastRunAt: IsoDate | null;
  archivedAt: IsoDate | null;
  guards?: AgentGuardSettings;
  usage30d?: UsageTotals | null;
}

export type AgentRunRuntime = 'sdk' | 'core' | 'device';

export type AgentRunSandbox = (typeof AGENT_RUN_SANDBOXES)[number];

export const AGENT_RUN_SANDBOXES = ['none', 'bwrap', 'seatbelt'] as const;

export function agentRunSandbox(value: unknown): AgentRunSandbox | null {
  return (AGENT_RUN_SANDBOXES as readonly unknown[]).includes(value) ? (value as AgentRunSandbox) : null;
}

export interface AgentsRuntimeResponse {
  server: 'core' | 'sdk' | 'unavailable' | 'off';
  sandbox?: AgentRunSandbox;
  serverAgents?: boolean;
}

export interface AgentRunDetails extends AgentRun {
  provider: string;
  model: string | null;
  runner: string;
  cwd: string | null;
  branch?: string | null;
  repoName?: string | null;
  eventCount: number;
  runtime?: AgentRunRuntime | null;
  sandbox?: AgentRunSandbox | null;
  network?: AgentRunNetwork | null;
  planPhase?: RunPlanPhase | null;
  runnerWaitUntil?: IsoDate | null;
  runnerWaitReason?: RunRunnerWaitReason | null;
  queuePosition?: number | null;
}

export interface ProviderLimitSnapshot {
  userId: Id;
  provider: string;
  limits: ProviderLimits;
  source: 'pull' | 'push';
  updatedAt: IsoDate;
}

export interface PersistedRunEvent {
  seq: number;
  type: AgentRunEvent['type'];
  data: AgentRunEvent;
  createdAt: IsoDate;
}

export type AgentApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface AgentApproval {
  id: Id;
  runId: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  kind: 'tool' | 'request';
  title: string;
  detail: string;
  tool: string | null;
  input: unknown;
  status: AgentApprovalStatus;
  decidedBy: Id | null;
  comment: string | null;
  createdAt: IsoDate;
  decidedAt: IsoDate | null;
  risk?: ApprovalRisk;
  chat?: AgentApprovalChatRef;
  ruleId?: Id | null;
  autonomyLevel?: 'auto' | 'full' | null;
  stopRule?: StopRuleRef | null;
}

export interface AgentApprovalChatRef {
  channelId: Id;
  threadId: Id | null;
  triggerMessageId: Id | null;
  conversationId: Id | null;
}

export interface ProviderModel {
  id: string;
  label: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  description: string;
  version: string;
  latestVersion: string;
  versions: string[];
  updateAvailable: boolean;
  available: boolean;
  status: 'stable' | 'experimental' | 'coming_soon';
  login: 'cli_code' | 'device_code' | 'api_key' | 'oauth' | 'none';
  models: ProviderModel[];
  changelog: { version: string; date?: string; notes: string }[];
  installed?: boolean;
  icon?: string | null;
  planMode?: boolean;
}

export interface TaskBoard {
  id: Id;
  orgId: Id;
  projectId: Id;
  name: string;
  slug: string;
  description: string;
  team: string | null;
  position: number;
  isDefault: boolean;
  defaultRepoIds: Id[];
  linearTeam?: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export const DEFAULT_TASK_BOARD_NAME = 'Main';

export interface TaskColumn {
  id: Id;
  projectId: Id;
  boardId: Id;
  key: string;
  name: string;
  color: string | null;
  position: number;
  isDone: boolean;
}

export interface TaskComment {
  id: Id;
  taskId: Id;
  author: Actor;
  body: string;
  metadata: JsonObject;
  editedAt: IsoDate | null;
  createdAt: IsoDate;
}

export const TASK_ACTIVITY_KINDS = [
  'created',
  'updated',
  'status_changed',
  'assigned',
  'priority_changed',
  'labels_changed',
  'commented',
  'agent_run_started',
  'agent_run_finished',
  'workflow_started',
  'workflow_finished',
  'linear_synced',
  'linear_pushed',
  'linear_push_failed',
  'linear_removed',
  'board_changed',
  'repo_changed',
] as const;

export type TaskActivityKind = (typeof TASK_ACTIVITY_KINDS)[number];

export interface TaskActivity {
  id: Id;
  taskId: Id;
  actor: Actor;
  kind: TaskActivityKind;
  data: JsonObject;
  createdAt: IsoDate;
}

export interface TaskAgentRun {
  runId: Id;
  agentId: Id;
  agentName: string;
  status: RunStatus;
  startedAt: IsoDate;
  finishedAt?: IsoDate | null;
  startedBy: Actor;
}

export interface TaskFilter {
  projectId?: Id;
  orgId?: Id;
  boardId?: Id;
  status?: string[];
  assignee?: string[];
  labels?: string[];
  source?: string[];
  priority?: string[];
  q?: string;
  limit?: number;
}

export interface MoveTaskInput {
  status: string;
  index?: number;
}

export interface CreateFromConversationInput {
  orgId: Id;
  projectId: Id;
  boardId?: Id;
  messageId: Id;
  includeThread?: boolean;
  title?: string;
  description?: string;
  assignee?: Actor | null;
  labels?: string[];
  priority?: Task['priority'];
  startWorkflowId?: Id;
}

export interface AssignAgentInput {
  agentId: Id;
  instruction?: string;
  run?: boolean;
  actingUserId: Id;
  runnerTarget?: string;
  repoId?: Id;
  waitForMe?: boolean;
}

export interface WorkflowArtifact {
  id: Id;
  runId: Id;
  stepId: Id | null;
  nodeId: string | null;
  name: string;
  title: string;
  docId: Id | null;
  body: string | null;
  createdBy: Actor;
  createdAt: IsoDate;
}

export interface WorkflowSummary {
  id: Id;
  slug: string | null;
  name: string;
  description: string;
  projectId: Id | null;
  needsTask: boolean;
}

export interface ChannelSummary {
  id: Id;
  name: string;
  kind: Channel['kind'];
  projectId: Id | null;
}

export interface IntegrationEventPayload {
  orgId: Id;
  app: string;
  event: string;
  payload: JsonObject;
}
