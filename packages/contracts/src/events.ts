import { z } from 'zod';
import type {
  Agent,
  AgentRunEvent,
  AgentStatus,
  Automation,
  AutomationRun,
  Channel,
  ChannelMember,
  HiveNotification,
  Id,
  Installation,
  KnowledgeDoc,
  Message,
  OrgMember,
  PresenceStatus,
  Project,
  Reaction,
  RunStatus,
  Task,
  UserSettings,
  WorkflowRun,
  WorkflowStep,
} from './domain.ts';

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
  // core
  'presence.changed': { userId: Id; status: PresenceStatus };
  'org.member.added': { member: OrgMember };
  'org.member.updated': { member: OrgMember };
  'project.created': { project: Project };
  'project.updated': { project: Project };
  'user.settings.changed': { userId: Id; settings: UserSettings };
  notification: { notification: HiveNotification };

  // chat
  'chat.channel.created': { channel: Channel };
  'chat.channel.updated': { channel: Channel };
  'chat.channel.member.added': { member: ChannelMember };
  'chat.channel.member.removed': { channelId: Id; memberKind: ChannelMember['memberKind']; memberId: Id };
  'chat.message.created': { message: Message };
  'chat.message.updated': { message: Message };
  'chat.message.deleted': { channelId: Id; messageId: Id; threadId: Id | null };
  'chat.reaction.changed': { channelId: Id; messageId: Id; reactions: Reaction[] };
  'chat.unread.changed': { channelId: Id; unread: number; mentions: number };
  /** streaming agent reply (partial text) attached to a placeholder message */
  'chat.message.streaming': { channelId: Id; messageId: Id; text: string; done: boolean };

  // agents
  'agent.created': { agent: Agent };
  'agent.updated': { agent: Agent };
  'agent.status.changed': { agentId: Id; orgId: Id; status: AgentStatus; runId?: Id; reason?: string };
  'agent.run.started': { runId: Id; agentId: Id; orgId: Id; actingUserId: Id };
  'agent.run.event': { runId: Id; agentId: Id; event: AgentRunEvent };
  'agent.run.finished': { runId: Id; agentId: Id; status: RunStatus; result: string | null; error: string | null };

  // marketplace
  'marketplace.installed': { installation: Installation };
  'marketplace.updated': { installation: Installation; fromVersion: string };
  'marketplace.uninstalled': { orgId: Id; kind: Installation['kind']; slug: string };

  // tasks
  'task.created': { task: Task };
  'task.updated': { task: Task; changes: (keyof Task)[] };
  'task.deleted': { taskId: Id; projectId: Id; orgId: Id };

  // workflows
  'workflow.run.updated': { run: WorkflowRun };
  'workflow.step.updated': { runId: Id; step: WorkflowStep };
  'workflow.approval.requested': { runId: Id; nodeId: string; approverIds: Id[]; title: string; criteria: string };
  'workflow.approval.decided': { runId: Id; nodeId: string; decision: 'approve' | 'reject'; userId: Id; comment?: string };

  // automations
  'automation.updated': { automation: Automation };
  'automation.run.finished': { run: AutomationRun };

  // knowledge
  'knowledge.doc.changed': { doc: KnowledgeDoc; change: 'created' | 'updated' | 'deleted' };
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
export type AudienceSpec =
  | { users: Id[] }
  | { org: Id }
  | { channel: Id }
  | { project: Id }
  | { topic: string };

export type Audience = AudienceSpec | AudienceSpec[];

// ---------------------------------------------------------------------------------------------
// WebSocket protocol (single endpoint /ws)
// ---------------------------------------------------------------------------------------------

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

export type WsServerMessage =
  | { t: 'hello'; userId: Id; connectionId: string; online: { userId: Id; status: PresenceStatus }[] }
  | WsEventFrame
  | { t: 'presence'; userId: Id; status: PresenceStatus }
  | { t: 'typing'; userId: Id; channelId: Id; threadId: Id | null }
  | { t: 'subscribed'; topics: string[]; denied: string[] }
  | { t: 'pong'; id?: string }
  | { t: 'error'; code: string; message: string };

/** Close codes used by the server. */
export const WS_CLOSE = {
  unauthorized: 4401,
  serverShutdown: 4000,
} as const;
