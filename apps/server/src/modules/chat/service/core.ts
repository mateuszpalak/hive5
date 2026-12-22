import { computeChannelExpiry, choicesExpired, messageChoices, type Actor, type Channel, type Id, type JsonObject, type Mention, type Message, type OrgRole, type Reaction } from '@hive/contracts';
import type { ModuleContext, Queryable, ServerMessage } from '../../../sdk.ts';
import type { ChatAttachments } from '../attachments.ts';
import type { ChatConversations } from '../conversations.ts';
import type { ChatDecisions } from '../decisions.ts';
import type { ActivityTracker, ChatNotificationPrefs } from '../notifications.ts';
import type { ChatReminders } from '../reminders.ts';
import type { ChannelRow, MemberRow } from '../types.ts';
import type { ChannelAudienceCache } from './audience-cache.ts';

export const MAX_BODY = 20_000;
export const DEFAULT_CHANNEL_NAME = 'general';

export const CHANNEL_COLS =
  'c.id, c.org_id, c.project_id, c.kind, c.name, c.topic, c.dm_key, c.is_default, c.created_by, c.created_at, c.updated_at, c.archived_at, c.ttl_days, c.last_activity_at, c.archive_reason, c.template_slug';

const REACTIONS_SQL = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object('emoji', r.emoji, 'userIds', r.user_ids) ORDER BY r.first_at)
  FROM (SELECT emoji, jsonb_agg(user_id ORDER BY created_at) AS user_ids, min(created_at) AS first_at
        FROM chat_reactions WHERE message_id = m.id GROUP BY emoji) r
), '[]'::jsonb) AS reactions`;

export const MESSAGE_COLS = `m.id, m.channel_id, m.thread_id, m.author_kind, m.author_id, m.body, m.mentions, m.attachments,
  m.metadata, m.reply_count, m.last_reply_at, m.edited_at, m.deleted_at, m.created_at, m.also_sent_to_channel, m.conversation_id, ${REACTIONS_SQL}`;

export interface MessageRow {
  id: Id;
  channelId: Id;
  threadId: Id | null;
  authorKind: 'user' | 'agent' | 'system';
  authorId: Id | null;
  body: string;
  mentions: Mention[];
  attachments: Message['attachments'];
  metadata: JsonObject;
  replyCount: number;
  lastReplyAt: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  alsoSentToChannel: boolean;
  conversationId: Id | null;
  reactions: Reaction[];
}

export type ChatMessage = Message & { lastReplyAt: string | null };

export function toMessage(r: MessageRow): ChatMessage {
  const author: Actor = r.authorKind === 'system' ? { kind: 'system' } : { kind: r.authorKind, id: r.authorId ?? '00000000-0000-0000-0000-000000000000' };
  return {
    id: r.id,
    channelId: r.channelId,
    threadId: r.threadId,
    author,
    body: r.body,
    mentions: r.mentions ?? [],
    reactions: r.reactions ?? [],
    attachments: r.attachments ?? [],
    replyCount: r.replyCount,
    lastReplyAt: r.lastReplyAt,
    metadata: r.metadata ?? {},
    editedAt: r.editedAt,
    deletedAt: r.deletedAt,
    createdAt: r.createdAt,
    ...(r.alsoSentToChannel ? { alsoSentToChannel: true } : {}),
    ...(r.conversationId ? { conversationId: r.conversationId } : {}),
  };
}

export function toChannel(r: ChannelRow): Channel {
  const ttlDays = r.ttlDays ?? null;
  const lastActivityAt = r.lastActivityAt ?? null;
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    kind: r.kind,
    name: r.name,
    topic: r.topic,
    createdBy: r.createdBy,
    createdAt: r.createdAt,
    archivedAt: r.archivedAt,
    ephemeral: ttlDays !== null,
    ttlDays,
    lastActivityAt,
    expiresAt: r.archivedAt || ttlDays === null ? null : computeChannelExpiry(lastActivityAt ?? r.createdAt, ttlDays),
    archiveReason: r.archiveReason ?? null,
    templateSlug: r.templateSlug ?? null,
  };
}

export function systemI18n(message: ServerMessage): JsonObject {
  return message.params ? { key: message.key, params: { ...message.params } } : { key: message.key };
}

export function dmKey(members: Mention[]): string {
  return [...new Set(members.map((m) => `${m.kind}:${m.id.toLowerCase()}`))].sort().join(',');
}

export function normalizeChannelName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 80);
}

export interface Access {
  channel: ChannelRow;
  member: MemberRow | null;
  orgRole: OrgRole | null;
  canRead: boolean;
  canWrite: boolean;
  canManage: boolean;
}

export { isUniqueViolation } from '../../../sdk.ts';

export const TAB_READ_JOIN = `LEFT JOIN chat_conversations cv ON cv.id = m.conversation_id
    LEFT JOIN chat_conversation_members ccm ON ccm.conversation_id = m.conversation_id AND ccm.user_id = $1::uuid`;
export const TAB_READ_SQL = `cv.archived_at IS NULL
      AND m.created_at > coalesce(CASE WHEN m.conversation_id IS NULL THEN cm.last_read_at ELSE ccm.last_read_at END, '-infinity')`;

export function waitingAddressee(message: Pick<Message, 'author' | 'metadata'>, now: Date = new Date()): Id | null {
  const choices = messageChoices(message.metadata);
  if (!choices?.addressedTo || choices.answer || choices.decision?.cancelled || choicesExpired(choices, now)) return null;
  if (message.author.kind !== 'agent' && !choices.decision) return null;
  return choices.addressedTo;
}

export function messageLink(m: Pick<Message, 'id' | 'channelId' | 'threadId' | 'conversationId'>): string {
  const q = new URLSearchParams();
  if (m.conversationId) q.set('c', m.conversationId);
  if (m.threadId) q.set('thread', m.threadId);
  q.set('message', m.id);
  return `/chat/${m.channelId}?${q.toString()}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

export async function memberUserIds(db: Queryable, channelId: Id): Promise<Id[]> {
  const rows = await db<{ memberId: Id }[]>`
    SELECT member_id FROM chat_channel_members WHERE channel_id = ${channelId} AND member_kind = 'user'`;
  return rows.map((r) => r.memberId);
}

export interface ChatCore {
  now: () => Date;
  readonly db: ModuleContext['db'];
  readonly activity: ActivityTracker;
  readonly audienceCache: ChannelAudienceCache;
  readonly attachments: ChatAttachments;
  readonly prefs: ChatNotificationPrefs;
  readonly reminders: ChatReminders;
  readonly conversations: ChatConversations;
  readonly decisions: ChatDecisions;
}

type Bound<D, F> = F extends (deps: D, ...args: infer A) => infer R ? (...args: A) => R : never;

export function bindDeps<D, T extends Record<string, (deps: D, ...args: never[]) => unknown>>(deps: D, fns: T): { [K in keyof T]: Bound<D, T[K]> } {
  const out: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(fns)) out[name] = (...args: never[]) => fn(deps, ...args);
  return out as { [K in keyof T]: Bound<D, T[K]> };
}
