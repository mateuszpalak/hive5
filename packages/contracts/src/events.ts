import { z } from 'zod';
import type { ChainBrake, LimitPause } from './limit-guard.ts';
import type { ResultReviewStatus } from './result-review.ts';
import type { PlanFirstChannelSetting, RunPlan } from './plan-first.ts';
import type { AgentDecision, AgentDecisionStatus, FlowBudgetAction, FlowBudgetState } from './agent-decisions.ts';
import type { Agent, AgentStatus } from './agents.ts';
import type { AgentRunEvent, RunStatus } from './runs.ts';
import type { Automation, AutomationRun, AutomationPollState } from './automations.ts';
import type { Channel, ChannelMember, ChatConversation, Message, Reaction, ChannelNotificationLevel } from './chat.ts';
import type { HiveNotification } from './notifications.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { Installation } from './marketplace.ts';
import type { KnowledgeDoc, MemoryItem } from './knowledge.ts';
import type { OrgMember, PresenceStatus, User } from './identity.ts';
import type { Project, ProjectRepo } from './projects.ts';
import type { Task, TaskUpdateOrigin } from './tasks.ts';
import type { UserSettings } from './user-settings.ts';
import type { WorkflowRun, WorkflowStep, WorkflowDefinition } from './workflows.ts';
import type { ProviderAccountStatus, ProviderLimits } from './providers.ts';
import type { AgentStatusLine } from './statuses.ts';
import type { Device } from './devices.ts';
import type { ExternalWorkspaceSource, LocalLiveEndReason } from './local-sessions.ts';
import type { RemoteAgent, RemoteAgentTask } from './a2a.ts';
import type { Handoff, TeamSettings } from './team.ts';
import type { CodeRepoInfo, EmbeddingIndexStatus } from './search.ts';
import type { AgentApproval, IntegrationEventPayload, TaskActivity, TaskBoard, TaskColumn, TaskComment, WorkflowArtifact } from './modules.ts';
import type { Reminder } from './reminders.ts';
import type { Decision } from './decisions.ts';
import type { ThreadSubscription } from './chat-v3.ts';
import type { AgentActivityRow, AgentTurnUsage } from './agents-v3.ts';
import type { CanvasDocument } from './canvas.ts';
import type { ChannelPinView } from './channel-templates.ts';
import type { GateRulesCard } from './gates.ts';
import { modulesOffSchema, type ModuleState } from './org-modules.ts';
import type { WorkStreamChanged } from './work-streams.ts';
import { isRecord } from './json.ts';

export interface HiveEventMap {
  'presence.changed': { userId: Id; status: PresenceStatus };
  'org.member.added': { member: OrgMember };
  'org.member.updated': { member: OrgMember };
  'org.member.removed': { orgId: Id; userId: Id };
  'org.invites.changed': { orgId: Id };
  'project.created': { project: Project; createdBy?: Id };
  'project.updated': { project: Project };
  'project.deleted': { orgId: Id; projectId: Id };
  'project.repos.updated': { orgId: Id; projectId: Id; repos: ProjectRepo[] };
  'user.settings.changed': { userId: Id; settings: UserSettings };
  'user.profile.changed': { user: User };
  'sidebar.layout.changed': { orgId: Id; scope: 'channels' | 'agents'; userId: Id | null };
  notification: { notification: HiveNotification };
  'notification.quiet': { notification: HiveNotification };

  'chat.channel.created': { channel: Channel };
  'chat.channel.updated': { channel: Channel };
  'chat.channel.member.added': { member: ChannelMember };
  'chat.channel.member.removed': { channelId: Id; memberKind: ChannelMember['memberKind']; memberId: Id };
  'chat.message.created': { message: Message };
  'chat.message.updated': { message: Message };
  'chat.message.deleted': { channelId: Id; messageId: Id; threadId: Id | null };
  'chat.decision.changed': { decision: Decision };
  'chat.reaction.changed': { channelId: Id; messageId: Id; reactions: Reaction[] };
  'chat.unread.changed': { channelId: Id; unread: number; mentions: number };
  'chat.message.streaming': { channelId: Id; messageId: Id; text: string; done: boolean };
  'chat.agent.activity': { channelId: Id; messageId: Id; agentId: Id; activity: string | null; runId?: Id };
  'chat.agent.batching': { channelId: Id; threadId: Id | null; conversationId: Id | null; agentId: Id; userId: Id; until: IsoDate | null };
  'chat.conversation.created': { conversation: ChatConversation };
  'chat.conversation.updated': { conversation: ChatConversation };
  'chat.conversation.deleted': { channelId: Id; conversationId: Id };

  'agent.deleted': { agentId: Id; orgId: Id };
  'agent.approval.requested': { approval: AgentApproval };
  'agent.approval.decided': { approval: AgentApproval };
  'agent.provider.changed': { userId: Id; provider: string; status: ProviderAccountStatus };
  'agent.created': { agent: Agent };
  'agent.updated': { agent: Agent };
  'agent.proposal.changed': { proposalId: Id; agentId: Id; orgId: Id; status: 'pending' | 'accepted' | 'rejected' | 'superseded' };
  'agent.feedback.changed': { agentId: Id; orgId: Id; messageId: Id; userId: Id };
  'agent.status_line.changed': { agentId: Id; orgId: Id; statusLine: AgentStatusLine | null };
  'agent.status.changed': { agentId: Id; orgId: Id; status: AgentStatus; runId?: Id; reason?: string };
  'agent.run.started': { runId: Id; agentId: Id; orgId: Id; actingUserId: Id; executorUserId?: Id };
  'agent.provider.limits': { userId: Id; provider: string; limits: ProviderLimits };
  'agent.run.event': { runId: Id; agentId: Id; event: AgentRunEvent };
  'agent.run.finished': { runId: Id; agentId: Id; status: RunStatus; result: string | null; error: string | null };
  'agent.limit_pause.changed': { pause: LimitPause };
  'agent.plan.changed': { plan: RunPlan };
  'agent.plan_first.channel_changed': { orgId: Id; setting: PlanFirstChannelSetting };
  'agent.decision.recorded': { decision: AgentDecision };
  'agent.decision.changed': { decision: AgentDecision; previousStatus: AgentDecisionStatus };
  'agent.flow_budget.changed': { flow: FlowBudgetState };
  'agent.flow_budget.decided': { flowId: Id; orgId: Id; workflowRunId: Id | null; action: FlowBudgetAction; decidedBy: Id };
  'agent.chain_brake.changed': { brake: ChainBrake };
  'agent.review.changed': { reviewId: Id; orgId: Id; runIds: Id[]; status: ResultReviewStatus; latestVersion: number };
  'agent.chain.continued': { brakeId: Id; orgId: Id; channelId: Id; triggerMessageId: Id; agentIds: Id[] };
  'runner.device.changed': { device: Device };
  'runner.device.limits': { deviceId: Id; ownerId: Id; provider: string; limits: ProviderLimits };
  'runner.local_sessions.changed': { deviceId: Id; source?: ExternalWorkspaceSource };
  'runner.local_live.output': { attachId: string; seq: number; dataBase64: string };
  'runner.local_live.resized': { attachId: string; cols: number; rows: number };
  'runner.local_live.detached': { attachId: string; reason: LocalLiveEndReason };
  'runner.preview.changed': { runId: Id; deviceId: Id };
  'runner.pairing.decided': { pairingId: Id; status: 'approved' | 'denied'; device: Device | null };

  'marketplace.installed': { installation: Installation };
  'marketplace.updated': { installation: Installation; fromVersion: string; updatedBy: Id };
  'marketplace.uninstalled': { orgId: Id; kind: Installation['kind']; slug: string };
  'marketplace.settings.updated': { installation: Installation; updatedBy: Id };
  'marketplace.item.published': { orgId: Id; kind: Installation['kind']; slug: string; version: string; publishedBy: Id };
  'integration.event': IntegrationEventPayload;

  'task.created': { task: Task };
  'task.updated': { task: Task; changes: (keyof Task)[]; origin?: TaskUpdateOrigin };
  'task.deleted': { taskId: Id; projectId: Id; boardId: Id; orgId: Id };
  'task.comment.created': { taskId: Id; projectId: Id; boardId: Id; comment: TaskComment };
  'task.comment.updated': { taskId: Id; projectId: Id; boardId: Id; comment: TaskComment };
  'task.comment.deleted': { taskId: Id; projectId: Id; boardId: Id; commentId: Id };
  'task.activity.created': { taskId: Id; projectId: Id; boardId: Id; activity: TaskActivity };
  'task.columns.updated': { projectId: Id; boardId: Id; columns: TaskColumn[] };
  'task.boards.updated': { orgId: Id; projectId: Id; boards: TaskBoard[] };
  'task.linear.synced': { orgId: Id; created: number; updated: number; at: IsoDate; error: string | null };

  'workflow.run.updated': { run: WorkflowRun };
  'workflow.step.updated': { runId: Id; step: WorkflowStep };
  'workflow.approval.requested': { runId: Id; nodeId: string; approverIds: Id[]; title: string; criteria: string };
  'workflow.definition.changed': { workflow: WorkflowDefinition; change: 'created' | 'updated' | 'deleted' };
  'workflow.artifact.created': { runId: Id; artifact: WorkflowArtifact };
  'workflow.approval.decided': { runId: Id; nodeId: string; decision: 'approve' | 'reject'; userId: Id; comment?: string };
  'workflow.review.requested': { runId: Id; nodeId: string; reviewerIds: Id[]; title: string; reason: string };
  'workflow.review.decided': { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; userId: Id; comment?: string };

  'workflow.stream.changed': WorkStreamChanged;

  'automation.updated': { automation: Automation };
  'automation.deleted': { automationId: Id; orgId: Id };
  'automation.run.started': { run: AutomationRun };
  'automation.run.finished': { run: AutomationRun };
  'automation.poll.updated': { orgId: Id; state: AutomationPollState };
  'automation.pr_fix.changed': { orgId: Id; fixId: Id; projectId: Id; taskId: Id | null };

  'knowledge.doc.changed': { doc: KnowledgeDoc; change: 'created' | 'updated' | 'deleted' };
  'knowledge.memory.changed': { memory: MemoryItem; change: 'created' | 'updated' | 'deleted' };
  'knowledge.rules.changed': { orgId: Id; projectId: Id | null };
  'knowledge.embeddings.status': { orgId: Id; status: EmbeddingIndexStatus };
  'knowledge.code.status': { orgId: Id; repo: CodeRepoInfo };

  'team.handoff.changed': { handoff: Handoff };
  'team.settings.changed': { userId: Id; orgId: Id; settings: TeamSettings };

  'a2a.remote_agent.changed': { remoteAgent: RemoteAgent; change: 'created' | 'updated' | 'deleted' };
  'a2a.task.updated': { task: RemoteAgentTask };

  'reminder.changed': { reminder: Reminder; change: 'created' | 'updated' | 'deleted' };
  'reminder.fired': { reminder: Reminder };
  'chat.channel.expired': { channelId: Id; orgId: Id };
  'chat.channel.notifications.changed': { channelId: Id; userId: Id; level: ChannelNotificationLevel };
  'chat.thread.subscription.changed': { subscription: ThreadSubscription };
  'agent.activity.row': { runId: Id; agentId: Id; row: AgentActivityRow };
  'agent.usage.recorded': { usage: AgentTurnUsage };
  'canvas.updated': { canvas: CanvasDocument };
  'marketplace.channel.pins.changed': { channelId: Id; pins: ChannelPinView[] };
  'workflow.evidence.changed': { runId: Id };
  'workflow.pull_request.changed': { runId: Id };
  'workflow.deploy_check.changed': { checkId: Id };
  'workflow.gate.rules.changed': { runId: Id; nodeId: string; card: GateRulesCard };
  'inbox.changed': { userId: Id; conversationId?: string };
  'features.changed': { orgId: Id; featureId: string; enabled: boolean };
  'modules.changed': { orgId: Id; moduleId: string; enabled: boolean; modules: ModuleState[] };
}

export type HiveEventType = keyof HiveEventMap & string;
export type HiveEventPayload<K extends HiveEventType> = HiveEventMap[K];

export type AudienceSpec = { users: Id[]; org?: Id } | { org: Id } | { channel: Id } | { project: Id } | { topic: string };

export type Audience = AudienceSpec | AudienceSpec[];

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

export const wsServerControlMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    userId: wsIdSchema,
    connectionId: wsIdSchema,
    online: z.array(z.object({ userId: wsIdSchema, status: presenceStatusSchema })).max(10_000),
    contractRevision: z.number().int().nonnegative().optional(),
    capabilities: z.array(z.string().max(200)).max(500).optional(),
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

function isBoundedString(v: unknown, min: number, max: number): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max;
}

const EVENT_PAYLOAD_CHECKS: ReadonlyMap<string, (payload: Record<string, unknown>) => boolean> = new Map<HiveEventType, (payload: Record<string, unknown>) => boolean>([
  ['agent.run.event', (p) => isBoundedString(p.runId, 1, MAX_WS_ID_CHARS) && isRecord(p.event) && isBoundedString(p.event.type, 1, 100)],
]);

export function isWsEventFrame(v: unknown): v is WsEventFrame {
  if (!isRecord(v) || v.t !== 'event') return false;
  const { type, payload, ts } = v;
  if (!isBoundedString(type, 1, MAX_WS_EVENT_TYPE_CHARS) || !isBoundedString(ts, 0, MAX_WS_TS_CHARS) || !isRecord(payload)) return false;
  return EVENT_PAYLOAD_CHECKS.get(type)?.(payload) ?? true;
}

export const wsEventFrameSchema = z.custom<WsEventFrame>(isWsEventFrame, 'Invalid event frame');

export const wsServerMessageSchema = z.union([wsEventFrameSchema, wsServerControlMessageSchema]);

export const WS_CLOSE = {
  unauthorized: 4401,
  serverShutdown: 4000,
} as const;
