import type { Actor, Agent, AgentRun, AgentRunEvent, Channel, Id, IsoDate, JsonObject, ProviderLimits, RunStatus, Task } from './domain.ts';
import type { AgentGuardSettings, UsageTotals } from './agents-v3.ts';
import type { ApprovalRisk } from './approval-risk.ts';
import type { RunPlanPhase } from './plan-first.ts';
import type { AgentRunNetwork } from './agent-network.ts';
import type { StopRuleRef } from './stop-rules.ts';

/**
 * Cross-module wire types, events and service methods that the modules added on top of the base
 * contracts. They used to be declared ad hoc inside each module (server and web copies); keeping
 * them here gives one source of truth for the server, the web client and the tests.
 *
 * Module-internal types (DB rows, executor state, UI-only view models) stay inside the modules.
 */

// ---------------------------------------------------------------------------------------------
// agents
// ---------------------------------------------------------------------------------------------

/** Agent as returned by /api/agents: the shared `Agent` plus UI fields. */
export interface AgentDetails extends Agent {
  traits: string[];
  /** 'server' (v1); 'device:<id>' / 'my-device' later (PLAN §4a) */
  runnerTarget: string;
  sourceSlug: string | null;
  statusReason: string | null;
  statusRunId: Id | null;
  turn: number;
  lastRunAt: IsoDate | null;
  archivedAt: IsoDate | null;
  /** v3 (PLAN §15.1 p.4): guard hooks (absent = DEFAULT_AGENT_GUARDS) */
  guards?: AgentGuardSettings;
  /** v3 (PLAN §15.1 p.8): usage of the last 30 days (owner and admins only) */
  usage30d?: UsageTotals | null;
}

/** where the agent process ran: in-process Agent SDK, the hive5-core daemon, or a device runner */
export type AgentRunRuntime = 'sdk' | 'core' | 'device';

/**
 * PLQ-556 (D53): the OS sandbox a run got: `bwrap` (Hive5 Core with bubblewrap), `seatbelt` (macOS
 * Seatbelt, PLQ-553/PLQ-554) or `none` (Hive5 Core without a sandbox, or the in-process Agent
 * SDK). Device runs record it since PLQ-554 (`run.accepted.sandbox`); before that null.
 */
export type AgentRunSandbox = 'none' | 'bwrap' | 'seatbelt';

export const AGENT_RUN_SANDBOXES = ['none', 'bwrap', 'seatbelt'] as const satisfies readonly AgentRunSandbox[];

/** a sandbox value from a device or a daemon, or null when it is not one we know */
export function agentRunSandbox(value: unknown): AgentRunSandbox | null {
  return (AGENT_RUN_SANDBOXES as readonly unknown[]).includes(value) ? (value as AgentRunSandbox) : null;
}

/** PLQ-556: GET /api/agents/runtime: where server runs execute and whether they get an OS sandbox. */
export interface AgentsRuntimeResponse {
  /**
   * `off` (PLQ-575, D60 h2): the transitional server mode is off, the server starts no agent session
   * (neither Hive5 Core nor the in-process Agent SDK). Absent on servers before PLQ-575.
   */
  server: 'core' | 'sdk' | 'unavailable' | 'off';
  /** absent on a server before PLQ-556 (the UI then treats server runs as unsandboxed) */
  sandbox?: AgentRunSandbox;
  /**
   * D60 (PLQ-573): the transitional server mode (h2, `HIVE_LEGACY_SERVER_RUNTIME`): the server still runs
   * agents and offers "Move to the server". Absent on older servers (treated as on).
   */
  serverAgents?: boolean;
}

export interface AgentRunDetails extends AgentRun {
  provider: string;
  model: string | null;
  runner: string;
  cwd: string | null;
  eventCount: number;
  /** v2: execution runtime (absent for runs recorded before hive5-core) */
  runtime?: AgentRunRuntime | null;
  /** PLQ-556: OS sandbox of the run (server runs; device runs since PLQ-554); null / absent = not recorded */
  sandbox?: AgentRunSandbox | null;
  /** PLQ-562: the network the run got (recorded when it starts); null / absent = not recorded */
  network?: AgentRunNetwork | null;
  /** PLQ-433: plan-first runs: still planning (read-only) or working on the approved plan; null = not plan-first */
  planPhase?: RunPlanPhase | null;
  /** D60 (PLQ-573, a1): a run waiting for a device is blocked with "Hand off…" after this; null / absent = not waiting */
  runnerWaitUntil?: IsoDate | null;
}

/** v2 (PLAN §5a): last known limits of a user (team limits view, handoff suggestions) */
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

/** Human approval requested by a running agent (ask-first tool use or `request_approval`). */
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
  /** risk chips computed by the server where `input` may be withheld (chat cards); else derive with `approvalRisk` */
  risk?: ApprovalRisk;
  /** where the run was started from chat (GET /api/agents/approvals/channel/:id) */
  chat?: AgentApprovalChatRef;
  /** PLQ-428: approved automatically by this permission rule (no person decided) */
  ruleId?: Id | null;
  /** PLQ-430: approved automatically by the run's autonomy level (no person decided) */
  autonomyLevel?: 'auto' | 'full' | null;
  /** PLQ-434: the call hit this stop rule; it always waits for a person (no "Always allow") */
  stopRule?: StopRuleRef | null;
}

/** The chat turn an approval belongs to: the agent's reply to `triggerMessageId`. */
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
  /** active version ('' when not installed) */
  version: string;
  latestVersion: string;
  versions: string[];
  updateAvailable: boolean;
  available: boolean;
  status: 'stable' | 'experimental' | 'coming_soon';
  /** PLQ-427: `device_code`: the user types a code on the provider page (Codex) */
  login: 'cli_code' | 'device_code' | 'api_key' | 'oauth' | 'none';
  models: ProviderModel[];
  changelog: { version: string; date?: string; notes: string }[];
  /**
   * Org scoped (`GET /api/agents/providers`): the provider has an enabled marketplace installation in
   * the current org. Without the marketplace module every provider plugin on the server counts.
   */
  installed?: boolean;
  /** marketplace catalog icon (manifest `icon`), so Settings renders the same logo as the Marketplace */
  icon?: string | null;
  /** PLQ-433: the active plugin version can plan first (manifest `provider.planMode`) */
  planMode?: boolean;
}

// ---------------------------------------------------------------------------------------------
// tasks
// ---------------------------------------------------------------------------------------------

/**
 * D36: a board of a project, a stream of work (usually one team). A project has at least one; the
 * default board takes tasks created without a board (API, Linear, automations). The team is a
 * label only: every member of the organization sees every board.
 */
export interface TaskBoard {
  id: Id;
  orgId: Id;
  projectId: Id;
  name: string;
  /** unique in the project, a-z0-9- */
  slug: string;
  description: string;
  /** optional team label (e.g. "Payments"); no visibility restriction */
  team: string | null;
  position: number;
  isDefault: boolean;
  /**
   * PLQ-453 (D36): repositories this board's work usually goes to (ids of the project's
   * repositories). Exactly one = the default repository for its tasks; several = the candidates
   * a person chooses from.
   */
  defaultRepoIds: Id[];
  /**
   * PLQ-456 (D36): the Linear team (key such as `ENG`, or the team id) whose issues land on this
   * board; status changes are pushed to that team's workflow states. Unique inside a project; one
   * Linear team may link boards of several projects. Absent on servers before PLQ-456.
   */
  linearTeam?: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/**
 * PLQ-459 (D36): the default board of a team channel. Tasks created from the channel's messages
 * land on it unless a board is chosen. A channel of a project points only at a board of that
 * project; a channel without a project may point at any board of its organization.
 */
export interface ChannelBoard {
  channelId: Id;
  boardId: Id;
  projectId: Id;
  boardName: string;
}

/** Name of the board every project gets first (migration 405 and new projects). */
export const DEFAULT_TASK_BOARD_NAME = 'Main';

/** A configurable kanban column (status) of a board. */
export interface TaskColumn {
  id: Id;
  projectId: Id;
  /** D36: columns belong to a board */
  boardId: Id;
  /** value stored in Task.status */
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

export type TaskActivityKind =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'assigned'
  | 'priority_changed'
  | 'labels_changed'
  | 'commented'
  | 'agent_run_started'
  | 'agent_run_finished'
  | 'workflow_started'
  | 'workflow_finished'
  | 'linear_synced'
  | 'linear_pushed'
  | 'linear_push_failed'
  | 'linear_removed'
  | 'board_changed'
  | 'repo_changed';

export interface TaskActivity {
  id: Id;
  taskId: Id;
  actor: Actor;
  kind: TaskActivityKind;
  data: JsonObject;
  createdAt: IsoDate;
}

/** Entry in task.context.agentRuns: runs started from the task. */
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
  /** D36: only tasks of this board */
  boardId?: Id;
  status?: string[];
  /** "user:<id>", "agent:<id>", "none" */
  assignee?: string[];
  labels?: string[];
  source?: string[];
  priority?: string[];
  q?: string;
  limit?: number;
}

export interface MoveTaskInput {
  status: string;
  /** target index inside the column (0 = top); defaults to the end */
  index?: number;
}

export interface CreateFromConversationInput {
  orgId: Id;
  projectId: Id;
  /** D36: absent = the channel's default board (PLQ-459) when it is in this project, else the project's default board */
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
  /** extra instruction appended to the generated prompt */
  instruction?: string;
  /** start the agent right away (default true) */
  run?: boolean;
  /** user whose provider account runs the agent */
  actingUserId: Id;
  /** v2: where the agent runs (server | my-device | device:<id>; default: the agent's runner) */
  runnerTarget?: string;
  /** PLQ-453 (D36): the repository chosen before the start; it is also saved as the task's repository */
  repoId?: Id;
  /** PLQ-617 (D67 b1): "Wait for me" for this run (the person's choice in the run dialog) */
  waitForMe?: boolean;
}

// ---------------------------------------------------------------------------------------------
// workflows
// ---------------------------------------------------------------------------------------------

/** Artifact produced by a workflow step (also saved as a knowledge doc of type `artifact`). */
export interface WorkflowArtifact {
  id: Id;
  runId: Id;
  stepId: Id | null;
  nodeId: string | null;
  name: string;
  title: string;
  docId: Id | null;
  /** content (also kept when the doc lives in knowledge; rendered by {{artifacts.<name>}}) */
  body: string | null;
  createdBy: Actor;
  createdAt: IsoDate;
}

/** Lightweight entry for pickers (tasks, chat, automations). */
export interface WorkflowSummary {
  id: Id;
  slug: string | null;
  name: string;
  description: string;
  projectId: Id | null;
}

// ---------------------------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------------------------

/** Lightweight entry for pickers (automations, workflows). */
export interface ChannelSummary {
  id: Id;
  name: string;
  kind: Channel['kind'];
  projectId: Id | null;
}

// ---------------------------------------------------------------------------------------------
// integrations
// ---------------------------------------------------------------------------------------------

/** `integration.event`: produced by an app integration (webhook or AppContext.emit). */
export interface IntegrationEventPayload {
  orgId: Id;
  app: string;
  event: string;
  payload: JsonObject;
}
