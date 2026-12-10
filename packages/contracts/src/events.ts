import { z } from 'zod';
import type { ChainBrake, LimitPause } from './limit-guard.ts';
import type { ResultReviewStatus } from './result-review.ts';
import type { PlanFirstChannelSetting, RunPlan } from './plan-first.ts';
import type { AgentDecision, AgentDecisionStatus, FlowBudgetAction, FlowBudgetState } from './agent-decisions.ts';
import type {
  Agent,
  AgentRunEvent,
  AgentStatus,
  Automation,
  AutomationRun,
  Channel,
  ChannelMember,
  ChatConversation,
  HiveNotification,
  Id,
  Installation,
  KnowledgeDoc,
  Message,
  OrgMember,
  PresenceStatus,
  Project,
  ProjectRepo,
  Reaction,
  RunStatus,
  Task,
  User,
  UserSettings,
  WorkflowRun,
  WorkflowStep,
  WorkflowDefinition,
  IsoDate,
  MemoryItem,
  ProviderAccountStatus,
  ProviderLimits,
} from './domain.ts';
import type { AgentStatusLine } from './statuses.ts';
import type { Device, ExternalWorkspaceSource, LocalLiveEndReason } from './runners.ts';
import type { RemoteAgent, RemoteAgentTask } from './a2a.ts';
import type { CoreSessionSummary } from './core.ts';
import type { Handoff, TeamSettings } from './team.ts';
import type { CodeRepoInfo, EmbeddingIndexStatus } from './search.ts';
import type { AutomationPollState } from './domain.ts';
import type { AgentApproval, IntegrationEventPayload, TaskActivity, TaskBoard, TaskColumn, TaskComment, WorkflowArtifact } from './modules.ts';
import type { Reminder } from './reminders.ts';
import type { Decision } from './decisions.ts';
import type { ThreadSubscription } from './chat-v3.ts';
import type { AgentActivityRow, AgentTurnUsage } from './agents-v3.ts';
import type { CanvasDocument } from './canvas.ts';
import type { GateRulesCard } from './gates.ts';
import type { ChannelNotificationLevel } from './domain.ts';
import { modulesOffSchema, type ModuleState } from './org-modules.ts';

/**
 * Every event that flows through the server bus (and, when it has an audience, over WebSocket to
 * clients). Keys are `<module>.<entity>.<verb>`.
 *
 * Modules may add their own events WITHOUT editing this file, using declaration merging:
 *
 * ```ts
 * declare module '@hive/contracts' {
 *   interface HiveEventMap { 'chat.pin.added': { messageId: string } }
 * }
 * ```
 */
export interface HiveEventMap {
  'presence.changed': { userId: Id; status: PresenceStatus };
  'org.member.added': { member: OrgMember };
  'org.member.updated': { member: OrgMember };
  /** PLQ-477: an admin removed a person from the org (audience: the org and that person) */
  'org.member.removed': { orgId: Id; userId: Id };
  /** PLQ-477: invites changed (created, resent, revoked, accepted); audience: the org */
  'org.invites.changed': { orgId: Id };
  /** `createdBy`: PLQ-485, the person who created it (seeded names follow their language) */
  'project.created': { project: Project; createdBy?: Id };
  'project.updated': { project: Project };
  /** PLQ-631 (D89): an admin deleted an archived project for good (audience: the org); ids only, no content */
  'project.deleted': { orgId: Id; projectId: Id };
  /** PLQ-451: a project's repositories changed (audience: the org); `repos` is the full new list */
  'project.repos.updated': { orgId: Id; projectId: Id; repos: ProjectRepo[] };
  'user.settings.changed': { userId: Id; settings: UserSettings };
  /** name, title, status, time zone or avatar changed (audience: the person's orgs) */
  'user.profile.changed': { user: User };
  /** idea U8: sidebar groups changed: the person's own (`userId`, sent to them) or the org default (`userId: null`, the org) */
  'sidebar.layout.changed': { orgId: Id; scope: 'channels' | 'agents'; userId: Id | null };
  notification: { notification: HiveNotification };
  /**
   * A notification held back from popups and toasts (e.g. an agent replying in a DM while the person
   * is online; the unread badge is enough). Clients may only play the notification sound for it.
   */
  'notification.quiet': { notification: HiveNotification };

  'chat.channel.created': { channel: Channel };
  'chat.channel.updated': { channel: Channel };
  'chat.channel.member.added': { member: ChannelMember };
  'chat.channel.member.removed': { channelId: Id; memberKind: ChannelMember['memberKind']; memberId: Id };
  'chat.message.created': { message: Message };
  'chat.message.updated': { message: Message };
  'chat.message.deleted': { channelId: Id; messageId: Id; threadId: Id | null };
  /** PLQ-432: a decision request was answered, expired or cancelled */
  'chat.decision.changed': { decision: Decision };
  'chat.reaction.changed': { channelId: Id; messageId: Id; reactions: Reaction[] };
  'chat.unread.changed': { channelId: Id; unread: number; mentions: number };
  /** streaming agent reply (partial text) attached to a placeholder message */
  'chat.message.streaming': { channelId: Id; messageId: Id; text: string; done: boolean };
  /** what a streaming agent is doing right now (tool use); null clears the indicator */
  /** `runId`: the run behind the reply, sent once it started (idea W1: the work block streams live) */
  'chat.agent.activity': { channelId: Id; messageId: Id; agentId: Id; activity: string | null; runId?: Id };
  /**
   * idea F4: the agent waits a moment for the rest of a burst of messages before it answers them in
   * one turn (`until` = when it starts at the latest). `until: null` clears the indicator.
   */
  'chat.agent.batching': { channelId: Id; threadId: Id | null; conversationId: Id | null; agentId: Id; userId: Id; until: IsoDate | null };
  /** PLQ-407: a tab of a private conversation was created / renamed / archived / closed by me */
  'chat.conversation.created': { conversation: ChatConversation };
  'chat.conversation.updated': { conversation: ChatConversation };
  /** PLQ-638 (D88): a tab was deleted for good with its messages and the content of its runs */
  'chat.conversation.deleted': { channelId: Id; conversationId: Id };

  'agent.deleted': { agentId: Id; orgId: Id };
  'agent.approval.requested': { approval: AgentApproval };
  'agent.approval.decided': { approval: AgentApproval };
  /** a user's provider account changed (login / logout): sent to that user only */
  'agent.provider.changed': { userId: Id; provider: string; status: ProviderAccountStatus };
  'agent.created': { agent: Agent };
  'agent.updated': { agent: Agent };
  /** an agent proposed new instructions for itself, or the proposal was decided: owner + admins */
  'agent.proposal.changed': { proposalId: Id; agentId: Id; orgId: Id; status: 'pending' | 'accepted' | 'rejected' | 'superseded' };
  /** someone rated an agent reply (👍 / 👎): the agent's owner + admins (stats), and the rater */
  'agent.feedback.changed': { agentId: Id; orgId: Id; messageId: Id; userId: Id };
  /** F11: the agent's status line (`set_status`) was set, replaced or cleared: org */
  'agent.status_line.changed': { agentId: Id; orgId: Id; statusLine: AgentStatusLine | null };
  'agent.status.changed': { agentId: Id; orgId: Id; status: AgentStatus; runId?: Id; reason?: string };
  'agent.run.started': { runId: Id; agentId: Id; orgId: Id; actingUserId: Id; executorUserId?: Id };
  /** v2: new Claude limits of a user (pulled or pushed by a run): sent to that user */
  'agent.provider.limits': { userId: Id; provider: string; limits: ProviderLimits };
  'agent.run.event': { runId: Id; agentId: Id; event: AgentRunEvent };
  'agent.run.finished': { runId: Id; agentId: Id; status: RunStatus; result: string | null; error: string | null };
  /** F7: a run paused at 95 % of its payer's limit, or the pause was decided */
  'agent.limit_pause.changed': { pause: LimitPause };
  /** PLQ-433: a plan was handed over or decided (the conversation + the people of the run) */
  'agent.plan.changed': { plan: RunPlan };
  /** PLQ-433: a conversation's "Plan first" default changed */
  'agent.plan_first.channel_changed': { orgId: Id; setting: PlanFirstChannelSetting };
  /** PLQ-561 (D57): a decide-and-report run recorded an agent decision (the conversation + the person reported to) */
  'agent.decision.recorded': { decision: AgentDecision };
  /** PLQ-561 (D57): an agent decision changed status (confirmed, change requested, revision applied …) */
  'agent.decision.changed': { decision: AgentDecision; previousStatus: AgentDecisionStatus };
  /** PLQ-561 PR 7 (D57): a decide-and-report flow parked at its budget, or the stop was decided (payer + the conversation) */
  'agent.flow_budget.changed': { flow: FlowBudgetState };
  /**
   * PLQ-561 PR 7 (server only): the payer or an admin decided a flow's budget stop. A workflow engine
   * that parked a workflow run (`workflowRunId`) starts its next agent step on `continue` and ends
   * the run on `end`; chat / task runs are continued or ended by the agents module itself.
   */
  'agent.flow_budget.decided': { flowId: Id; orgId: Id; workflowRunId: Id | null; action: FlowBudgetAction; decidedBy: Id };
  /** F12: an agent ↔ agent chain waits for a person, or it was decided */
  'agent.chain_brake.changed': { brake: ChainBrake };
  /** PLQ-429: a result review got a new version or a decision (same audience as the run) */
  'agent.review.changed': { reviewId: Id; orgId: Id; runIds: Id[]; status: ResultReviewStatus; latestVersion: number };
  /** F12 (server only): "Continue (+N)": the chat starts the runs the chain was stopped at */
  'agent.chain.continued': { brakeId: Id; orgId: Id; channelId: Id; triggerMessageId: Id; agentIds: Id[] };
  /** a device runner connected / disconnected / was registered, renamed, shared or revoked */
  'runner.device.changed': { device: Device };
  /** the sessions of an external workspace tool on a device changed (audience: the device owner); `source` since PLQ-544 */
  'runner.local_sessions.changed': { deviceId: Id; source?: ExternalWorkspaceSource };
  /** PLQ-470: bytes of a live herdr view (to the device owner only) */
  'runner.local_live.output': { attachId: string; seq: number; dataBase64: string };
  /** PLQ-470: the herdr pane of a live view changed size */
  'runner.local_live.resized': { attachId: string; cols: number; rows: number };
  /** PLQ-470: a live herdr view ended */
  'runner.local_live.detached': { attachId: string; reason: LocalLiveEndReason };
  /** v2: a headless runner pairing was approved / denied (sent to the approving user) */
  'runner.pairing.decided': { pairingId: Id; status: 'approved' | 'denied'; device: Device | null };
  /** v2: a Hive5 Core session on a device/the server changed (diagnostics UI) */
  'runner.core.session.changed': { deviceId: Id | null; session: CoreSessionSummary };

  'marketplace.installed': { installation: Installation };
  'marketplace.updated': { installation: Installation; fromVersion: string };
  'marketplace.uninstalled': { orgId: Id; kind: Installation['kind']; slug: string };
  'marketplace.settings.updated': { installation: Installation };
  'marketplace.item.published': { orgId: Id; kind: Installation['kind']; slug: string; version: string; publishedBy: Id };
  /** event produced by an app integration (webhook or AppContext.emit) */
  'integration.event': IntegrationEventPayload;

  'task.created': { task: Task };
  'task.updated': { task: Task; changes: (keyof Task)[] };
  'task.deleted': { taskId: Id; projectId: Id; boardId: Id; orgId: Id };
  'task.comment.created': { taskId: Id; projectId: Id; boardId: Id; comment: TaskComment };
  'task.comment.updated': { taskId: Id; projectId: Id; boardId: Id; comment: TaskComment };
  'task.comment.deleted': { taskId: Id; projectId: Id; boardId: Id; commentId: Id };
  'task.activity.created': { taskId: Id; projectId: Id; boardId: Id; activity: TaskActivity };
  'task.columns.updated': { projectId: Id; boardId: Id; columns: TaskColumn[] };
  /** D36: a board was created, renamed, reordered, made the default or deleted */
  'task.boards.updated': { orgId: Id; projectId: Id; boards: TaskBoard[] };
  /** PLQ-459 (D36): a channel's default board was set or cleared (`board: null`); audience: the channel */
  'task.linear.synced': { orgId: Id; created: number; updated: number; at: IsoDate; error: string | null };

  'workflow.run.updated': { run: WorkflowRun };
  'workflow.step.updated': { runId: Id; step: WorkflowStep };
  'workflow.approval.requested': { runId: Id; nodeId: string; approverIds: Id[]; title: string; criteria: string };
  'workflow.definition.changed': { workflow: WorkflowDefinition; change: 'created' | 'updated' | 'deleted' };
  'workflow.artifact.created': { runId: Id; artifact: WorkflowArtifact };
  'workflow.approval.decided': { runId: Id; nodeId: string; decision: 'approve' | 'reject'; userId: Id; comment?: string };
  /** v2: a step entered `needs_review` */
  'workflow.review.requested': { runId: Id; nodeId: string; reviewerIds: Id[]; title: string; reason: string };
  'workflow.review.decided': { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; userId: Id; comment?: string };

  'automation.updated': { automation: Automation };
  'automation.deleted': { automationId: Id; orgId: Id };
  'automation.run.started': { run: AutomationRun };
  'automation.run.finished': { run: AutomationRun };
  /** v2: poll trigger state changed (polled, failed, rescheduled) */
  'automation.poll.updated': { orgId: Id; state: AutomationPollState };

  'knowledge.doc.changed': { doc: KnowledgeDoc; change: 'created' | 'updated' | 'deleted' };
  'knowledge.memory.changed': { memory: MemoryItem; change: 'created' | 'updated' | 'deleted' };
  'knowledge.rules.changed': { orgId: Id; projectId: Id | null };
  /** v2: embedding index progress (admins) */
  'knowledge.embeddings.status': { orgId: Id; status: EmbeddingIndexStatus };
  /** code index status of one project changed (Wiedza → Kod) */
  'knowledge.code.status': { orgId: Id; repo: CodeRepoInfo };

  // team (v2, PLAN §5a): handoffs go to requester + executor, settings to the user
  'team.handoff.changed': { handoff: Handoff };
  'team.settings.changed': { userId: Id; orgId: Id; settings: TeamSettings };

  // a2a (v2)
  'a2a.remote_agent.changed': { remoteAgent: RemoteAgent; change: 'created' | 'updated' | 'deleted' };
  'a2a.task.updated': { task: RemoteAgentTask };

  /** reminders are private: always sent to the owner only */
  'reminder.changed': { reminder: Reminder; change: 'created' | 'updated' | 'deleted' };
  'reminder.fired': { reminder: Reminder };
  /** a channel was auto-archived after its TTL (also emits chat.channel.updated) */
  'chat.channel.expired': { channelId: Id; orgId: Id };
  /** the viewer's notification level of a channel (sent to that user) */
  'chat.channel.notifications.changed': { channelId: Id; userId: Id; level: ChannelNotificationLevel };
  'chat.thread.subscription.changed': { subscription: ThreadSubscription };
  /** readable activity row created or updated in place (topic `agent.run:<runId>`) */
  'agent.activity.row': { runId: Id; agentId: Id; row: AgentActivityRow };
  /** one turn's usage recorded (owner + admins) */
  'agent.usage.recorded': { usage: AgentTurnUsage };
  'canvas.updated': { canvas: CanvasDocument };
  /** the rules card of a gate was re-evaluated */
  'workflow.gate.rules.changed': { runId: Id; nodeId: string; card: GateRulesCard };
  /** something in the person's inbox changed: refetch (sent to that user) */
  'inbox.changed': { userId: Id; conversationId?: string };
  /** an org server flag of a preview feature changed */
  'features.changed': { orgId: Id; featureId: string; enabled: boolean };
  /** PLQ-636 (D86): an optional module was switched on or off in the org; `modules` is the new state of all modules */
  'modules.changed': { orgId: Id; moduleId: string; enabled: boolean; modules: ModuleState[] };
}

export type HiveEventType = keyof HiveEventMap & string;
export type HiveEventPayload<K extends HiveEventType> = HiveEventMap[K];

/**
 * Who receives an event over WebSocket. Internal-only events omit the audience.
 * - users: explicit user ids
 * - org: every member of the org
 * - channel: members of a chat channel (resolved by the chat module's audience resolver)
 * - project: members of the project's org (resolved by core; modules can refine)
 * - topic: every connection subscribed to the topic (subscription is authorized when made)
 */
export type AudienceSpec = { users: Id[] } | { org: Id } | { channel: Id } | { project: Id } | { topic: string };

export type Audience = AudienceSpec | AudienceSpec[];

// WebSocket protocol (single endpoint /ws)

export const wsClientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('subscribe'), topics: z.array(z.string().min(1).max(200)).max(100) }),
  z.object({ t: z.literal('unsubscribe'), topics: z.array(z.string().min(1).max(200)).max(100) }),
  z.object({
    t: z.literal('typing'),
    channelId: z.string().min(1),
    threadId: z.string().min(1).nullable().optional(),
  }),
  z.object({ t: z.literal('presence'), status: z.enum(['online', 'away']) }),
  z.object({ t: z.literal('ping'), id: z.string().optional() }),
]);
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;

export type WsEventFrame<K extends HiveEventType = HiveEventType> = {
  [P in K]: { t: 'event'; type: P; payload: HiveEventMap[P]; ts: string };
}[K];

const MAX_WS_ID_CHARS = 200;
const MAX_WS_EVENT_TYPE_CHARS = 200;
const MAX_WS_TS_CHARS = 64;

const wsIdSchema = z.string().min(1).max(MAX_WS_ID_CHARS);
const presenceStatusSchema = z.enum(['online', 'away', 'offline']);

/**
 * PLQ-515: server → client frames other than `event`, parsed by the web client (`lib/ws.ts`) before
 * they reach a handler or a store. Bounded; unknown keys are stripped.
 */
export const wsServerControlMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    userId: wsIdSchema,
    connectionId: wsIdSchema,
    online: z.array(z.object({ userId: wsIdSchema, status: presenceStatusSchema })).max(10_000),
    /** PLQ-421: `API_CONTRACT_REVISION` of the server (absent on servers older than revision 1) */
    contractRevision: z.number().int().nonnegative().optional(),
    /** PLQ-421: `SERVER_CAPABILITIES` of the server; may hold ids unknown to an older client */
    capabilities: z.array(z.string().max(200)).max(500).optional(),
    /** PLQ-636 (D86): optional modules that are off, per org of the connection (absent on older servers = all on) */
    modulesOff: modulesOffSchema.optional(),
  }),
  z.object({ t: z.literal('presence'), userId: wsIdSchema, status: presenceStatusSchema }),
  z.object({ t: z.literal('typing'), userId: wsIdSchema, channelId: wsIdSchema, threadId: wsIdSchema.nullable() }),
  z.object({ t: z.literal('subscribed'), topics: z.array(z.string().max(200)).max(1000), denied: z.array(z.string().max(200)).max(1000) }),
  z.object({ t: z.literal('pong'), id: z.string().max(200).optional() }),
  z.object({ t: z.literal('error'), code: z.string().max(200), message: z.string().max(2000) }),
]);
export type WsServerControlMessage = z.infer<typeof wsServerControlMessageSchema>;

export type WsServerMessage = WsServerControlMessage | WsEventFrame;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isBoundedString(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max;
}

/** per event type, a cheap extra check of the payload (the run stream is the hot path: no deep validation) */
const EVENT_PAYLOAD_CHECKS: ReadonlyMap<string, (payload: Record<string, unknown>) => boolean> = new Map<HiveEventType, (payload: Record<string, unknown>) => boolean>([
  ['agent.run.event', (p) => isBoundedString(p.runId, 1, MAX_WS_ID_CHARS) && isRecord(p.event) && isBoundedString(p.event.type, 1, 100)],
]);

/**
 * Envelope check of an `event` frame: `type` and `ts` are bounded strings, `payload` is an object.
 * The payload contents are not validated (they come from the server's own bus), except a cheap
 * check for the high-volume run stream. An event type this client does not know passes: no
 * listener handles it.
 */
export function isWsEventFrame(v: unknown): v is WsEventFrame {
  if (!isRecord(v) || v.t !== 'event') return false;
  const { type, payload, ts } = v;
  if (!isBoundedString(type, 1, MAX_WS_EVENT_TYPE_CHARS) || !isBoundedString(ts, 0, MAX_WS_TS_CHARS) || !isRecord(payload)) return false;
  return EVENT_PAYLOAD_CHECKS.get(type)?.(payload) ?? true;
}

export const wsEventFrameSchema = z.custom<WsEventFrame>(isWsEventFrame, 'Invalid event frame');

/** PLQ-515: every server → client WebSocket frame (parse with `safeParse`; drop and count failures) */
export const wsServerMessageSchema = z.union([wsEventFrameSchema, wsServerControlMessageSchema]);

/** Close codes used by the server. */
export const WS_CLOSE = {
  unauthorized: 4401,
  serverShutdown: 4000,
} as const;
