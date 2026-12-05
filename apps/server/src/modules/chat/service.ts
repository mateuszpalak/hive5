import {
  MAX_CHANNEL_TTL_DAYS,
  MIN_CHANNEL_TTL_DAYS,
  channelRouterSettings,
  normalizeRouterTopics,
  type ChannelRouterSettings,
  computeChannelExpiry,
  defaultNotificationLevel,
  roleAtLeast,
  shouldNotify,
  type Actor,
  type Audience,
  type Channel,
  type ChannelKind,
  type ChannelNotificationLevel,
  type ChannelSummary as ContractChannelSummary,
  type ChatService,
  type HiveNotification,
  type Id,
  type JsonObject,
  type Mention,
  type MemberKind,
  type Message,
  type OrgRole,
  type PostMessageInput,
  type Reaction,
  type StoredAttachment,
  type Transcript,
  choicesExpired,
  messageChoices,
  chatSearchFilters,
  isEmptyChatSearch,
  type ChatSearchParams,
  type ChatLastMessage,
  chatPreviewText,
} from '@hive/contracts';
import type { ModuleContext, Queryable, ServerMessage } from '../../sdk.ts';
import { badRequest, forbidden, notFound, sm, renderServerMessage, serverLocaleOf } from '../../sdk.ts';
import { ChatAttachments } from './attachments.ts';
import { ChatConversations, isDirectKind } from './conversations.ts';
import { ChatDecisions } from './decisions.ts';
import { findPlainHandles, parseMentions, previewText, resolvePlainMentions } from './mentions.ts';
import { ActivityTracker, ChatNotificationPrefs, autoMentionUserIds, markAutoMentions, realUserMentions } from './notifications.ts';
import { ChatReminders } from './reminders.ts';
import { renderTranscript } from './transcript.ts';
import { agentQuestionsFor, type ChatQuestion } from './questions.ts';
import type { ChatNotificationHints, ChannelMemberInfo, ChannelMemberRole, ChannelRow, ChannelSummary, DirectoryAgent, DirectoryUser, MemberRow, SearchHit } from './types.ts';

export const MAX_BODY = 20_000;
/** Name of the default channel created for a new org. Existing orgs keep theirs (found by `is_default`). */
export const DEFAULT_CHANNEL_NAME = 'general';
/**
 * Names adopted as the default channel when an org has no `is_default` channel yet. `ogólny` is the
 * name used before PLQ-487, kept so a legacy channel is reused instead of creating a second one.
 */
const DEFAULT_CHANNEL_NAMES = [DEFAULT_CHANNEL_NAME, 'ogólny'];
const CHANNEL_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u;

const CHANNEL_COLS =
  'c.id, c.org_id, c.project_id, c.kind, c.name, c.topic, c.dm_key, c.is_default, c.created_by, c.created_at, c.updated_at, c.archived_at, c.ttl_days, c.last_activity_at, c.archive_reason, c.template_slug, c.agent_router';

/** SQL: is the (active) temporary channel `c` past its inactivity TTL at $now? */
const EXPIRED_SQL = (now: string) => `c.ttl_days IS NOT NULL AND c.archived_at IS NULL AND NOT c.is_default
  AND coalesce(c.last_activity_at, c.created_at) + make_interval(days => c.ttl_days) <= ${now}`;

/** Reactions aggregated per emoji, ordered by first use. */
const REACTIONS_SQL = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object('emoji', r.emoji, 'userIds', r.user_ids) ORDER BY r.first_at)
  FROM (SELECT emoji, jsonb_agg(user_id ORDER BY created_at) AS user_ids, min(created_at) AS first_at
        FROM chat_reactions WHERE message_id = m.id GROUP BY emoji) r
), '[]'::jsonb) AS reactions`;

const MESSAGE_COLS = `m.id, m.channel_id, m.thread_id, m.author_kind, m.author_id, m.body, m.mentions, m.attachments,
  m.metadata, m.reply_count, m.last_reply_at, m.edited_at, m.deleted_at, m.created_at, m.also_sent_to_channel, m.conversation_id, ${REACTIONS_SQL}`;

interface MessageRow {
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
    // idea F3: only channels have the router (DMs answer anyway)
    ...(r.kind === 'public' || r.kind === 'private' ? { agentRouter: channelRouterSettings(r.agentRouter) } : {}),
  };
}

const TTL_RE_MSG = sm('channelTtlRange', { min: MIN_CHANNEL_TTL_DAYS, max: MAX_CHANNEL_TTL_DAYS });

function checkTtl(ttlDays: number | null | undefined): void {
  if (ttlDays === null || ttlDays === undefined) return;
  if (!Number.isInteger(ttlDays) || ttlDays < MIN_CHANNEL_TTL_DAYS || ttlDays > MAX_CHANNEL_TTL_DAYS) throw badRequest(TTL_RE_MSG);
}

/** "1 day", "7 days" (after … without activity) */
/** PLQ-485: `metadata.i18n` of a system message (its key and params, see `systemMessageI18n`) */
export function systemI18n(message: ServerMessage): JsonObject {
  return message.params ? { key: message.key, params: { ...message.params } } : { key: message.key };
}

export function dmKey(members: Mention[]): string {
  return [...new Set(members.map((m) => `${m.kind}:${m.id.toLowerCase()}`))].sort().join(',');
}

/** "New Kanał!" → "new-kanał" (letters incl. Polish, digits, - and _). */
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
  /** may post (members; public channels auto-join) */
  canWrite: boolean;
  /** may rename/archive/manage members */
  canManage: boolean;
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === '23505';

/**
 * Core chat logic (channels, membership, messages, reactions, unread, search). Agent dispatch
 * lives in agent-runner.ts; HTTP in routes.ts.
 */
export class Chat implements ChatService {
  readonly #ctx: ModuleContext;
  /** uploads, permissions and lifecycle of message files */
  readonly attachments: ChatAttachments;
  /** v3: recent client activity per user (activeElsewhere) */
  readonly activity = new ActivityTracker();
  /** v3: notification levels and thread subscriptions */
  readonly prefs: ChatNotificationPrefs;
  /** v3: "Remind me later" (also exposed to other modules as `chat.reminders`) */
  readonly reminders: ChatReminders;
  /** PLQ-407: tabs of private conversations */
  readonly conversations: ChatConversations;
  /** PLQ-432: decision requests (also exposed to other modules as `chat.decisions`) */
  readonly decisions: ChatDecisions;
  /** clock (tests) */
  now: () => Date = () => new Date();
  #agentDirCache = new Map<Id, { at: number; agents: DirectoryAgent[] }>();

  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
    this.attachments = new ChatAttachments(ctx, this);
    this.prefs = new ChatNotificationPrefs(ctx);
    this.reminders = new ChatReminders(ctx, this);
    this.conversations = new ChatConversations(ctx, this);
    this.decisions = new ChatDecisions(ctx, this);
  }

  // ------------------------------------------------------------------------------------------
  // attachments (ChatService v2)
  // ------------------------------------------------------------------------------------------

  getAttachment(attachmentId: Id): Promise<StoredAttachment | null> {
    return this.attachments.get(attachmentId);
  }

  readAttachment(attachmentId: Id): Promise<{ attachment: StoredAttachment; data: Uint8Array } | null> {
    return this.attachments.read(attachmentId);
  }

  get db() {
    return this.#ctx.db;
  }

  // ------------------------------------------------------------------------------------------
  // audiences
  // ------------------------------------------------------------------------------------------

  /** Members (resolver) + non-member viewers of public channels (topic `channel:<id>`). */
  /**
   * Who receives a channel's events: its members, plus `channel:<id>` topic subscribers for public
   * channels (people viewing without joining). Private channels and DMs go to members only, so a
   * removed member stops receiving them immediately (topics are authorized at subscribe time).
   */
  audience(channel: Pick<Channel, 'id'> & { kind?: Channel['kind'] }): Audience {
    if (channel.kind && channel.kind !== 'public') return [{ channel: channel.id }];
    return [{ channel: channel.id }, { topic: `channel:${channel.id}` }];
  }

  channelEventAudience(channel: Pick<Channel, 'id' | 'kind' | 'orgId'>): Audience {
    return channel.kind === 'public' ? [{ org: channel.orgId }, { topic: `channel:${channel.id}` }] : this.audience(channel);
  }

  // ------------------------------------------------------------------------------------------
  // lookups
  // ------------------------------------------------------------------------------------------

  async getChannelRow(channelId: Id, db: Queryable = this.db): Promise<ChannelRow | null> {
    if (!isUuid(channelId)) return null;
    const [row] = await db.unsafe<ChannelRow[]>(`SELECT ${CHANNEL_COLS} FROM chat_channels c WHERE c.id = $1`, [channelId]);
    return row ?? null;
  }

  async getChannel(channelId: Id): Promise<Channel | null> {
    const row = await this.getChannelRow(channelId);
    return row ? toChannel(row) : null;
  }

  async getMessage(messageId: Id, db: Queryable = this.db): Promise<ChatMessage | null> {
    if (!isUuid(messageId)) return null;
    const [row] = await db.unsafe<MessageRow[]>(`SELECT ${MESSAGE_COLS} FROM chat_messages m WHERE m.id = $1`, [messageId]);
    return row ? toMessage(row) : null;
  }

  async getMember(channelId: Id, kind: MemberKind, id: Id, db: Queryable = this.db): Promise<MemberRow | null> {
    const [row] = await db<MemberRow[]>`
      SELECT channel_id, member_kind, member_id, role, last_read_at, joined_at FROM chat_channel_members
      WHERE channel_id = ${channelId} AND member_kind = ${kind} AND member_id = ${id}`;
    return row ?? null;
  }

  async getChannelUserIds(channelId: Id): Promise<Id[]> {
    if (!isUuid(channelId)) return [];
    const rows = await this.db<{ memberId: Id }[]>`
      SELECT member_id FROM chat_channel_members WHERE channel_id = ${channelId} AND member_kind = 'user'`;
    return rows.map((r) => r.memberId);
  }

  async access(userId: Id, channelId: Id): Promise<Access> {
    const channel = await this.getChannelRow(channelId);
    if (!channel) throw notFound(sm('channelNotFound'));
    const [orgRole, member] = await Promise.all([this.#ctx.auth.getOrgRole(userId, channel.orgId), this.getMember(channel.id, 'user', userId)]);
    const inOrg = orgRole !== null;
    const canRead = inOrg && (channel.kind === 'public' || member !== null);
    const archived = channel.archivedAt !== null;
    const canWrite = canRead && !archived && (member !== null || channel.kind === 'public');
    const canManage = canRead && (channel.kind === 'public' || channel.kind === 'private') && (member?.role === 'owner' || roleAtLeast(orgRole!, 'admin'));
    return { channel, member, orgRole, canRead, canWrite, canManage };
  }

  async requireRead(userId: Id, channelId: Id): Promise<Access> {
    const a = await this.access(userId, channelId);
    // don't leak the existence of private channels
    if (!a.canRead) throw a.orgRole ? notFound(sm('channelNotFound')) : forbidden(sm('noAccessChannel'));
    return a;
  }

  async canRead(userId: Id, channelId: Id): Promise<boolean> {
    try {
      return (await this.access(userId, channelId)).canRead;
    } catch {
      return false;
    }
  }

  async canWrite(userId: Id, channelId: Id): Promise<boolean> {
    try {
      return (await this.access(userId, channelId)).canWrite;
    } catch {
      return false;
    }
  }

  /** Channel owner or org admin (rename, archive, members, publishing the channel document). */
  async canManage(userId: Id, channelId: Id): Promise<boolean> {
    try {
      return (await this.access(userId, channelId)).canManage;
    } catch {
      return false;
    }
  }

  /** Public and private (non-DM, not archived) channels of the org: for pickers in other modules. */
  async listChannels(orgId: Id): Promise<ContractChannelSummary[]> {
    if (!isUuid(orgId)) return [];
    return this.db<ContractChannelSummary[]>`
      SELECT id, name, kind, project_id FROM chat_channels
      WHERE org_id = ${orgId} AND kind IN ('public', 'private') AND archived_at IS NULL
      ORDER BY lower(name)`;
  }

  // ------------------------------------------------------------------------------------------
  // directory (names of users and agents)
  // ------------------------------------------------------------------------------------------

  async listUsers(orgId: Id): Promise<DirectoryUser[]> {
    const members = await this.#ctx.identity.listMembers(orgId);
    return members.map((m) => ({
      id: m.user.id,
      name: m.user.name,
      email: m.user.email,
      avatarUrl: m.user.avatarUrl,
      statusEmoji: m.user.statusEmoji ?? null,
      statusText: m.user.statusText ?? '',
      statusExpiresAt: m.user.statusExpiresAt ?? null,
    }));
  }

  /** Org agents via the agents service (cached 15 s); empty when the module is not loaded. */
  async listAgents(orgId: Id, { fresh = false }: { fresh?: boolean } = {}): Promise<DirectoryAgent[]> {
    const cached = this.#agentDirCache.get(orgId);
    if (!fresh && cached && Date.now() - cached.at < 15_000) return cached.agents;
    const agents = this.#ctx.services.optional('agents');
    if (!agents) return [];
    try {
      const list = await agents.listAgents(orgId);
      const out = list.map((a) => ({ id: a.id, slug: a.slug, name: a.name, avatar: a.avatar, role: a.role, status: a.status, skills: a.skills ?? [], statusLine: a.statusLine ?? null }));
      this.#agentDirCache.set(orgId, { at: Date.now(), agents: out });
      return out;
    } catch (err) {
      this.#ctx.log.warn({ err }, 'agents.listAgents failed');
      return cached?.agents ?? [];
    }
  }

  async agentInOrg(agentId: Id, orgId: Id): Promise<boolean> {
    const agents = this.#ctx.services.optional('agents');
    if (!agents) return false;
    try {
      const a = await agents.getAgent(agentId);
      return a !== null && a.orgId === orgId;
    } catch {
      return false;
    }
  }

  /** Display names for authors / members. Unknown → generic labels. */
  async nameResolver(orgId: Id, actors: (Actor | Mention)[]): Promise<(a: Actor | Mention) => string> {
    const userIds = [...new Set(actors.filter((a) => a.kind === 'user').map((a) => a.id!))];
    const users = new Map<Id, string>();
    if (userIds.length) {
      const rows = await this.db<{ id: Id; name: string }[]>`SELECT id, name FROM users WHERE id = ANY(${userIds}::uuid[])`;
      for (const r of rows) users.set(r.id, r.name);
    }
    const agents = new Map<Id, string>();
    if (actors.some((a) => a.kind === 'agent')) for (const a of await this.listAgents(orgId)) agents.set(a.id, a.name);
    return (a) => {
      if (a.kind === 'system') return 'Hive5';
      if (a.kind === 'user') return users.get(a.id!) ?? 'User';
      return agents.get(a.id!) ?? 'Agent';
    };
  }

  // ------------------------------------------------------------------------------------------
  // channels
  // ------------------------------------------------------------------------------------------

  /**
   * Make sure the org has a default channel and the user is in every default channel. PLQ-485
   * (D42): a new default channel is `#general` (PLQ-487) with a topic in this person's language
   * (the org's first member creates it); existing channels are never renamed.
   */
  async ensureDefaults(orgId: Id, userId: Id): Promise<void> {
    await this.db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`chat-defaults:${orgId}`}))`;
      const [existing] = await tx<{ id: Id }[]>`
        SELECT id FROM chat_channels WHERE org_id = ${orgId} AND is_default AND archived_at IS NULL LIMIT 1`;
      if (!existing) {
        const [byName] = await tx<{ id: Id }[]>`
          SELECT id FROM chat_channels
          WHERE org_id = ${orgId} AND kind IN ('public','private') AND lower(name) = ANY(${DEFAULT_CHANNEL_NAMES}::text[]) AND archived_at IS NULL
          ORDER BY lower(name) = ${DEFAULT_CHANNEL_NAME} DESC, created_at
          LIMIT 1`;
        if (byName) await tx`UPDATE chat_channels SET is_default = true, kind = 'public' WHERE id = ${byName.id}`;
        else {
          const topic = renderServerMessage(await this.#ctx.identity.localeOf(userId), sm('seed.defaultChannelTopic'));
          await tx`
            INSERT INTO chat_channels (org_id, kind, name, topic, is_default, created_by)
            VALUES (${orgId}, 'public', ${DEFAULT_CHANNEL_NAME}, ${topic}, true, ${userId})`;
        }
      }
      await tx`
        INSERT INTO chat_channel_members (channel_id, member_kind, member_id, last_read_at)
        SELECT c.id, 'user', ${userId}, now() FROM chat_channels c
        WHERE c.org_id = ${orgId} AND c.is_default AND c.archived_at IS NULL
        ON CONFLICT DO NOTHING`;
    });
  }

  async createChannel(input: {
    orgId: Id;
    userId: Id;
    name: string;
    kind: 'public' | 'private';
    topic?: string;
    projectId?: Id | null;
    members?: Mention[];
    /** v3: temporary channel: archived after this many days without activity */
    ttlDays?: number | null;
    templateSlug?: string | null;
  }): Promise<ChannelSummary> {
    const name = normalizeChannelName(input.name);
    if (!CHANNEL_NAME_RE.test(name)) throw badRequest(sm('channelNameMayContainLettersDigits'));
    checkTtl(input.ttlDays);
    if (input.projectId) {
      const project = await this.#ctx.identity.getProject(input.projectId);
      if (!project || project.orgId !== input.orgId) throw badRequest(sm('unknownProject'));
    }
    const extra = await this.validateMembers(input.orgId, input.members ?? []);
    let channel: ChannelRow;
    try {
      channel = await this.db.begin(async (tx) => {
        const [row] = await tx.unsafe<ChannelRow[]>(
          `INSERT INTO chat_channels (org_id, project_id, kind, name, topic, created_by, ttl_days, last_activity_at, template_slug)
           VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $7::int IS NULL THEN NULL ELSE now() END, $8)
           RETURNING ${CHANNEL_COLS.replace(/c\./g, '')}`,
          [input.orgId, input.projectId ?? null, input.kind, name, (input.topic ?? '').trim().slice(0, 250), input.userId, input.ttlDays ?? null, input.templateSlug ?? null] as never[],
        );
        await tx`
          INSERT INTO chat_channel_members (channel_id, member_kind, member_id, role, last_read_at)
          VALUES (${row!.id}, 'user', ${input.userId}, 'owner', now())`;
        for (const m of extra) {
          if (m.kind === 'user' && m.id === input.userId) continue;
          await tx`
            INSERT INTO chat_channel_members (channel_id, member_kind, member_id) VALUES (${row!.id}, ${m.kind}, ${m.id})
            ON CONFLICT DO NOTHING`;
        }
        return row!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw badRequest(sm('channelAlreadyExists', { name }));
      throw err;
    }
    await this.#ctx.audit({
      orgId: input.orgId,
      actor: { kind: 'user', id: input.userId },
      action: 'chat.channel.create',
      target: `channel:${channel.id}`,
      data: { name, kind: input.kind, ttlDays: input.ttlDays ?? null },
    });
    await this.#ctx.bus.emit('chat.channel.created', { channel: toChannel(channel) }, { audience: this.channelEventAudience(channel) });
    return (await this.summaryFor(input.userId, channel.id))!;
  }

  async updateChannel(
    userId: Id,
    channelId: Id,
    patch: { name?: string; topic?: string; archived?: boolean; projectId?: Id | null; ttlDays?: number | null; agentRouter?: Partial<ChannelRouterSettings> },
  ): Promise<ChannelSummary> {
    const a = await this.requireRead(userId, channelId);
    if (!a.canManage) throw forbidden(sm('cannotManageChannel'));
    const sets: Record<string, unknown> = {};
    let router: ChannelRouterSettings | null = null;
    if (patch.agentRouter !== undefined) {
      const current = channelRouterSettings(a.channel.agentRouter);
      const topics = patch.agentRouter.topics
        ? Object.fromEntries(
            Object.entries(patch.agentRouter.topics)
              .slice(0, 50)
              .map(([id, list]) => [id, normalizeRouterTopics(list ?? [])] as const)
              .filter(([, list]) => list.length),
          )
        : current.topics;
      const { enabled = current.enabled, maxPerHour = current.maxPerHour } = patch.agentRouter;
      router = channelRouterSettings({ enabled, maxPerHour, topics });
    }
    let archiveChange: 'archived' | 'restored' | null = null;
    if (patch.ttlDays !== undefined && patch.ttlDays !== (a.channel.ttlDays ?? null)) {
      checkTtl(patch.ttlDays);
      if (patch.ttlDays !== null && a.channel.isDefault) throw badRequest(sm('defaultChannelCannotTemporary'));
      sets['ttlDays'] = patch.ttlDays;
      // the countdown starts again from now
      sets['lastActivityAt'] = patch.ttlDays === null ? null : this.now().toISOString();
    }
    if (patch.name !== undefined) {
      const name = normalizeChannelName(patch.name);
      if (!CHANNEL_NAME_RE.test(name)) throw badRequest(sm('channelNameMayContainLettersDigits'));
      sets['name'] = name;
    }
    if (patch.topic !== undefined) sets['topic'] = patch.topic.trim().slice(0, 250);
    if (patch.archived !== undefined && patch.archived !== (a.channel.archivedAt !== null)) {
      if (patch.archived && a.channel.isDefault) throw badRequest(sm('defaultChannelCannotArchived'));
      sets['archivedAt'] = patch.archived ? this.now().toISOString() : null;
      sets['archiveReason'] = patch.archived ? 'manual' : null;
      // a restored temporary channel gets a fresh TTL (it would expire again right away)
      if (!patch.archived && (sets['ttlDays'] ?? a.channel.ttlDays) != null) sets['lastActivityAt'] = this.now().toISOString();
      archiveChange = patch.archived ? 'archived' : 'restored';
    }
    if (patch.projectId !== undefined) {
      if (patch.projectId) {
        const p = await this.#ctx.identity.getProject(patch.projectId);
        if (!p || p.orgId !== a.channel.orgId) throw badRequest(sm('unknownProject'));
      }
      sets['projectId'] = patch.projectId;
    }
    if (router) {
      await this.db`UPDATE chat_channels SET agent_router = ${this.db.json(router as never)} WHERE id = ${channelId}`;
      sets['agentRouter'] = router;
    }
    if (Object.keys(sets).length) {
      try {
        const { agentRouter: _stored, ...columns } = sets;
        if (Object.keys(columns).length) await this.db`UPDATE chat_channels SET ${this.db(columns as Record<string, string>)} WHERE id = ${channelId}`;
      } catch (err) {
        if (isUniqueViolation(err)) throw badRequest(sm('channelAlreadyExists', { name: String(sets['name']) }));
        throw err;
      }
      const row = (await this.getChannelRow(channelId))!;
      await this.#ctx.audit({
        orgId: row.orgId,
        actor: { kind: 'user', id: userId },
        action: 'chat.channel.update',
        target: `channel:${row.id}`,
        data: { fields: Object.keys(sets), ...(router ? { agentRouter: { enabled: router.enabled, maxPerHour: router.maxPerHour } } : {}) },
      });
      await this.#ctx.bus.emit('chat.channel.updated', { channel: toChannel(row) }, { audience: this.channelEventAudience(row) });
      if (archiveChange) {
        const who = (await this.nameResolver(row.orgId, [{ kind: 'user', id: userId }]))({ kind: 'user', id: userId });
        await this.postNotice(row, archiveChange === 'archived' ? sm('notice.channelArchived', { name: who }) : sm('notice.channelRestored', { name: who }), {
          kind: archiveChange === 'archived' ? 'channel_archived' : 'channel_restored',
          reason: 'manual',
          by: userId,
        });
      }
    }
    return (await this.summaryFor(userId, channelId))!;
  }

  // ------------------------------------------------------------------------------------------
  // temporary channels (PLAN §15.1 p.5)
  // ------------------------------------------------------------------------------------------

  /**
   * "Extend": restart the inactivity countdown (any member who may write). Changing the length
   * (`ttlDays`) needs channel management rights.
   */
  async extendChannel(userId: Id, channelId: Id, ttlDays?: number): Promise<ChannelSummary> {
    const a = await this.requireRead(userId, channelId);
    if (a.channel.archivedAt) throw badRequest(sm('channelArchivedChannelOwnerAdminRestore'));
    if (a.channel.ttlDays == null) throw badRequest(sm('notTemporaryChannel'));
    if (!a.canWrite || (!a.member && !a.canManage)) throw forbidden(sm('joinChannelExtend'));
    if (ttlDays !== undefined && ttlDays !== a.channel.ttlDays) {
      if (!a.canManage) throw forbidden(sm('channelOwnerAdminChangeInactivityTime'));
      checkTtl(ttlDays);
    }
    const days = ttlDays ?? a.channel.ttlDays;
    await this.db`UPDATE chat_channels SET last_activity_at = ${this.now().toISOString()}, ttl_days = ${days} WHERE id = ${channelId}`;
    const row = (await this.getChannelRow(channelId))!;
    await this.#ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: userId }, action: 'chat.channel.extend', target: `channel:${row.id}`, data: { ttlDays: days } });
    await this.#ctx.bus.emit('chat.channel.updated', { channel: toChannel(row) }, { audience: this.channelEventAudience(row) });
    return (await this.summaryFor(userId, channelId))!;
  }

  /**
   * Archive temporary channels whose TTL passed (background sweeper). The expiry is re-checked in
   * the UPDATE itself, so an extension or a message that lands meanwhile wins; several server
   * instances never archive a channel twice.
   */
  async sweepExpiredChannels(limit = 100): Promise<Channel[]> {
    const now = this.now().toISOString();
    const candidates = await this.db.unsafe<{ id: Id }[]>(`SELECT c.id FROM chat_channels c WHERE ${EXPIRED_SQL('$1::timestamptz')} ORDER BY c.created_at LIMIT $2`, [now, limit] as never[]);
    const archived: Channel[] = [];
    for (const { id } of candidates) {
      const [row] = await this.db.unsafe<ChannelRow[]>(
        `UPDATE chat_channels c SET archived_at = $2::timestamptz, archive_reason = 'ttl'
         WHERE c.id = $1 AND ${EXPIRED_SQL('$2::timestamptz')}
         RETURNING ${CHANNEL_COLS}`,
        [id, now] as never[],
      );
      if (!row) continue;
      const channel = toChannel(row);
      archived.push(channel);
      try {
        await this.#ctx.audit({ orgId: row.orgId, actor: { kind: 'system' }, action: 'chat.channel.expire', target: `channel:${row.id}`, data: { ttlDays: row.ttlDays ?? null } });
        await this.#ctx.bus.emit('chat.channel.updated', { channel }, { audience: this.channelEventAudience(row) });
        await this.#ctx.bus.emit('chat.channel.expired', { channelId: row.id, orgId: row.orgId }, { audience: this.channelEventAudience(row) });
        await this.postNotice(row, sm('notice.channelArchivedTtl', { count: row.ttlDays ?? 0 }), { kind: 'channel_archived', reason: 'ttl', ttlDays: row.ttlDays ?? null });
      } catch (err) {
        this.#ctx.log.warn({ err, channelId: row.id }, 'post-archive notice failed');
      }
    }
    return archived;
  }

  /**
   * System notice in a channel (archived / restored). Inserted directly (archived channels are
   * read-only for everybody else) and it does not count as activity. PLQ-485 (D42): the body is
   * English; `metadata.i18n` lets every reader see the notice in their own language.
   */
  async postNotice(channel: ChannelRow, notice: ServerMessage, metadata: JsonObject): Promise<ChatMessage> {
    const body = renderServerMessage('en', notice);
    const [row] = await this.db<{ id: Id }[]>`
      INSERT INTO chat_messages (org_id, channel_id, author_kind, body, metadata)
      VALUES (${channel.orgId}, ${channel.id}, 'system', ${body}, ${this.db.json({ ...metadata, notice: true, i18n: systemI18n(notice) } as never)})
      RETURNING id`;
    const message = (await this.getMessage(row!.id))!;
    await this.#ctx.bus.emit('chat.message.created', { message }, { audience: this.audience(channel) });
    return message;
  }

  /** Channels the user is a member of (sidebar), with unread / mention counts. */
  async listMyChannels(userId: Id, orgId: Id): Promise<ChannelSummary[]> {
    const rows = await this.db.unsafe<(ChannelRow & SummaryExtra)[]>(
      `${SUMMARY_SELECT} FROM chat_channel_members cm JOIN chat_channels c ON c.id = cm.channel_id
       WHERE cm.member_kind = 'user' AND cm.member_id = $1 AND c.org_id = $2 AND c.archived_at IS NULL
       ORDER BY c.kind, lower(c.name)`,
      [userId, orgId],
    );
    return this.#withLastMessages(await this.#withDmMembers(rows.map(toSummary)));
  }

  /**
   * D71: the sidebar preview of each conversation: its newest top-level message (a thread reply
   * only when it was also sent to the channel), people's and agents' messages only (system notices
   * are not a conversation), cut to one plain line here so a long message never travels to the
   * list. One query for the whole list (a lateral index lookup per channel, no N+1). Callers pass
   * only channels the user is a member of (`listMyChannels`), so it shows nothing the user could
   * not open: every DM tab is shared by the DM's members (PLQ-407), so the newest tab counts too.
   */
  async #withLastMessages(list: ChannelSummary[]): Promise<ChannelSummary[]> {
    if (!list.length) return list;
    const rows = await this.db<{ channelId: Id; id: Id; authorKind: 'user' | 'agent'; authorId: Id; body: string; attachments: number; createdAt: Date }[]>`
      SELECT ch.id AS channel_id, m.id, m.author_kind, m.author_id, m.body, m.attachments, m.created_at
      FROM unnest(${list.map((c) => c.id)}::uuid[]) AS ch(id)
      CROSS JOIN LATERAL (
        SELECT x.id, x.author_kind, x.author_id, left(x.body, 4000) AS body, (CASE WHEN jsonb_typeof(x.attachments) = 'array' THEN jsonb_array_length(x.attachments) ELSE 0 END)::int AS attachments, x.created_at
        FROM chat_messages x
        WHERE x.channel_id = ch.id AND x.deleted_at IS NULL AND x.author_kind IN ('user', 'agent')
          AND (x.thread_id IS NULL OR x.also_sent_to_channel)
        ORDER BY x.created_at DESC
        LIMIT 1
      ) m`;
    const by = new Map<Id, ChatLastMessage>();
    for (const r of rows) {
      by.set(r.channelId, {
        id: r.id,
        author: { kind: r.authorKind, id: r.authorId },
        text: chatPreviewText(r.body),
        attachments: r.attachments,
        createdAt: new Date(r.createdAt).toISOString(),
      });
    }
    return list.map((c) => ({ ...c, lastMessage: by.get(c.id) ?? null }));
  }

  /** Public channels (and private ones the user belongs to) for the browse dialog. */
  async browseChannels(userId: Id, orgId: Id, opts: { query?: string; includeArchived?: boolean } = {}): Promise<ChannelSummary[]> {
    const q = opts.query?.trim() ?? '';
    const rows = await this.db.unsafe<(ChannelRow & SummaryExtra)[]>(
      `${SUMMARY_SELECT} FROM chat_channels c
       LEFT JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $1
       WHERE c.org_id = $2 AND (c.kind = 'public' OR (c.kind = 'private' AND cm.member_id IS NOT NULL))
         AND ($3::boolean OR c.archived_at IS NULL)
         AND ($4 = '' OR hive_unaccent(c.name) ILIKE '%' || hive_unaccent($4) || '%' OR hive_unaccent(c.topic) ILIKE '%' || hive_unaccent($4) || '%')
       ORDER BY c.archived_at NULLS FIRST, lower(c.name) LIMIT 200`,
      [userId, orgId, opts.includeArchived ?? false, q],
    );
    return rows.map(toSummary);
  }

  async summaryFor(userId: Id, channelId: Id): Promise<ChannelSummary | null> {
    const rows = await this.db.unsafe<(ChannelRow & SummaryExtra)[]>(
      `${SUMMARY_SELECT} FROM chat_channels c
       LEFT JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $1
       WHERE c.id = $2`,
      [userId, channelId],
    );
    const [s] = await this.#withDmMembers(rows.map(toSummary));
    return s ?? null;
  }

  async #withDmMembers(list: ChannelSummary[]): Promise<ChannelSummary[]> {
    const dmIds = list.filter((c) => c.kind === 'dm' || c.kind === 'group_dm').map((c) => c.id);
    if (!dmIds.length) return list;
    const rows = await this.db<{ channelId: Id; memberKind: MemberKind; memberId: Id }[]>`
      SELECT channel_id, member_kind, member_id FROM chat_channel_members WHERE channel_id = ANY(${dmIds}::uuid[]) ORDER BY joined_at`;
    const by = new Map<Id, Mention[]>();
    for (const r of rows) {
      const arr = by.get(r.channelId) ?? [];
      arr.push({ kind: r.memberKind, id: r.memberId });
      by.set(r.channelId, arr);
    }
    return list.map((c) => (by.has(c.id) ? { ...c, members: by.get(c.id)! } : c));
  }

  async unreadFor(userId: Id, channelId: Id): Promise<{ unread: number; mentions: number }> {
    const s = await this.summaryFor(userId, channelId);
    return { unread: s?.unread ?? 0, mentions: s?.mentions ?? 0 };
  }

  // ------------------------------------------------------------------------------------------
  // membership
  // ------------------------------------------------------------------------------------------

  /** Drop unknown users/agents and members of other orgs. */
  async validateMembers(orgId: Id, members: Mention[]): Promise<Mention[]> {
    const out: Mention[] = [];
    const seen = new Set<string>();
    const userIds = members.filter((m) => m.kind === 'user').map((m) => m.id);
    const orgUsers = new Set(userIds.length ? await this.#ctx.identity.orgMemberIds(orgId) : []);
    for (const m of members) {
      const key = `${m.kind}:${m.id}`;
      if (seen.has(key) || !isUuid(m.id)) continue;
      seen.add(key);
      if (m.kind === 'user') {
        if (!orgUsers.has(m.id)) throw badRequest(sm('userNotMemberOrganization'));
        out.push(m);
      } else {
        if (!(await this.agentInOrg(m.id, orgId))) throw badRequest(sm('unknownAgent'));
        out.push(m);
      }
    }
    return out;
  }

  async addMembers(channelId: Id, members: Mention[], actor: Actor, opts: { validated?: boolean } = {}): Promise<void> {
    const channel = await this.getChannelRow(channelId);
    if (!channel) throw notFound(sm('channelNotFound'));
    // the members of a private conversation are its identity (`dm_key`): adding someone would turn
    // the 1:1 into a group under the 1:1's key; a group DM is a separate conversation (ensureDirectChannel)
    if (isDirectKind(channel.kind)) throw badRequest(sm('participantsCannotAddedDirectConversationCreate'));
    const valid = opts.validated ? members : await this.validateMembers(channel.orgId, members);
    for (const m of valid) {
      const [row] = await this.db<MemberRow[]>`
        INSERT INTO chat_channel_members (channel_id, member_kind, member_id, last_read_at)
        VALUES (${channelId}, ${m.kind}, ${m.id}, now())
        ON CONFLICT DO NOTHING
        RETURNING channel_id, member_kind, member_id, role, last_read_at, joined_at`;
      if (!row) continue;
      await this.#ctx.bus.emit(
        'chat.channel.member.added',
        { member: { channelId, memberKind: row.memberKind, memberId: row.memberId, lastReadAt: row.lastReadAt, joinedAt: row.joinedAt } },
        { audience: [...asArray(this.audience(channel)), ...(m.kind === 'user' ? [{ users: [m.id] }] : [])] },
      );
    }
    if (valid.length && actor.kind !== 'system')
      await this.#ctx.audit({ orgId: channel.orgId, actor, action: 'chat.channel.members.add', target: `channel:${channelId}`, data: { members: valid as never } });
  }

  async addMembersAs(userId: Id, channelId: Id, members: Mention[]): Promise<void> {
    const a = await this.requireRead(userId, channelId);
    if (a.channel.kind === 'dm' || a.channel.kind === 'group_dm') throw badRequest(sm('peopleCannotAddedDirectConversationCreate'));
    if (a.channel.archivedAt) throw badRequest(sm('channelArchived'));
    // any member may invite to a public channel; private channels: members too (chat-app-like), managers always
    if (!a.member && !a.canManage) throw forbidden(sm('onlyChannelMembersInvite'));
    await this.addMembers(channelId, members, { kind: 'user', id: userId });
  }

  async removeMember(userId: Id, channelId: Id, target: Mention): Promise<void> {
    const a = await this.requireRead(userId, channelId);
    const self = target.kind === 'user' && target.id === userId;
    if (a.channel.kind === 'dm') throw badRequest(sm('oneToOneConversationCannotBeLeft'));
    if (!self && !a.canManage) throw forbidden(sm('cannotRemoveMembersChannel'));
    if (a.channel.isDefault && target.kind === 'user') throw badRequest(sm('defaultChannelCannotLeft'));
    const res = await this.db`
      DELETE FROM chat_channel_members WHERE channel_id = ${channelId} AND member_kind = ${target.kind} AND member_id = ${target.id}`;
    if (res.count === 0) return;
    await this.#ctx.audit({
      orgId: a.channel.orgId,
      actor: { kind: 'user', id: userId },
      action: self ? 'chat.channel.leave' : 'chat.channel.members.remove',
      target: `channel:${channelId}`,
      data: { member: target as never },
    });
    await this.#ctx.bus.emit(
      'chat.channel.member.removed',
      { channelId, memberKind: target.kind, memberId: target.id },
      { audience: [...asArray(this.audience(a.channel)), ...(target.kind === 'user' ? [{ users: [target.id] }] : [])] },
    );
    // live subscriptions opened while they were a member must not outlive the membership
    if (target.kind === 'user') await this.#ctx.presence.revalidateTopics(target.id, `channel:${channelId}`);
  }

  async join(userId: Id, channelId: Id): Promise<ChannelSummary> {
    const a = await this.requireRead(userId, channelId);
    if (a.channel.kind !== 'public') throw forbidden(sm('invitedPrivateChannel'));
    if (a.channel.archivedAt) throw badRequest(sm('channelArchived'));
    if (!a.member) await this.addMembers(channelId, [{ kind: 'user', id: userId }], { kind: 'user', id: userId }, { validated: true });
    return (await this.summaryFor(userId, channelId))!;
  }

  async listMembers(userId: Id, channelId: Id): Promise<ChannelMemberInfo[]> {
    const a = await this.requireRead(userId, channelId);
    const rows = await this.db<MemberRow[]>`
      SELECT channel_id, member_kind, member_id, role, last_read_at, joined_at FROM chat_channel_members
      WHERE channel_id = ${channelId} ORDER BY member_kind DESC, joined_at`;
    const users = new Map<Id, { name: string; avatarUrl: string | null }>();
    const uids = rows.filter((r) => r.memberKind === 'user').map((r) => r.memberId);
    if (uids.length) {
      for (const u of await this.db<{ id: Id; name: string; avatarUrl: string | null }[]>`
        SELECT id, name, avatar_url FROM users WHERE id = ANY(${uids}::uuid[])`)
        users.set(u.id, u);
    }
    const agents = new Map((await this.listAgents(a.channel.orgId)).map((x) => [x.id, x]));
    return rows.map((r) => {
      const u = r.memberKind === 'user' ? users.get(r.memberId) : undefined;
      const ag = r.memberKind === 'agent' ? agents.get(r.memberId) : undefined;
      return {
        kind: r.memberKind,
        id: r.memberId,
        name: u?.name ?? ag?.name ?? (r.memberKind === 'agent' ? 'Agent' : 'User'),
        avatarUrl: u?.avatarUrl ?? ag?.avatar ?? null,
        role: r.role as ChannelMemberRole,
        joinedAt: r.joinedAt,
      };
    });
  }

  importClaudeConversation(input: Parameters<ChatService['importClaudeConversation']>[0]): Promise<{ channelId: Id; conversationId: Id; imported: number }> {
    return this.conversations.importClaude(input);
  }

  async ensureDirectChannel(input: { orgId: Id; members: Mention[]; createdBy?: Id }): Promise<{ channelId: Id }> {
    const members = dedupeMentions(input.members);
    if (members.length < 2) throw badRequest(sm('conversationNeedsLeastTwoParticipants'));
    if (members.length > 9) throw badRequest(sm('groupConversationMost9Participants'));
    if (!members.some((m) => m.kind === 'user')) throw badRequest(sm('conversationNeedsLeastOnePerson'));
    const key = dmKey(members);
    const [found] = await this.db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE org_id = ${input.orgId} AND dm_key = ${key}`;
    if (found) return { channelId: found.id };
    const kind: ChannelKind = members.length === 2 ? 'dm' : 'group_dm';
    const creator = input.createdBy ?? members.find((m) => m.kind === 'user')!.id;
    let created: ChannelRow | null = null;
    try {
      created = await this.db.begin(async (tx) => {
        const [row] = await tx.unsafe<ChannelRow[]>(
          `INSERT INTO chat_channels (org_id, kind, dm_key, created_by) VALUES ($1, $2, $3, $4)
           RETURNING ${CHANNEL_COLS.replace(/c\./g, '')}`,
          [input.orgId, kind, key, creator],
        );
        for (const m of members)
          await tx`INSERT INTO chat_channel_members (channel_id, member_kind, member_id, last_read_at)
                   VALUES (${row!.id}, ${m.kind}, ${m.id}, ${m.kind === 'user' && m.id === creator ? new Date().toISOString() : null})`;
        return row!;
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [again] = await this.db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE org_id = ${input.orgId} AND dm_key = ${key}`;
      if (again) return { channelId: again.id };
      throw err;
    }
    await this.#ctx.bus.emit('chat.channel.created', { channel: toChannel(created) }, { audience: this.audience(created) });
    return { channelId: created.id };
  }

  // ------------------------------------------------------------------------------------------
  // messages
  // ------------------------------------------------------------------------------------------

  /** `conversationId`: a tab of a private conversation (null / absent = the main tab). */
  async listMessages(channelId: Id, opts: { before?: string; after?: string; limit?: number; conversationId?: Id | null } = {}): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const conversationId = opts.conversationId ?? null;
    if (opts.after) {
      const rows = await this.db.unsafe<MessageRow[]>(
        `SELECT ${MESSAGE_COLS} FROM chat_messages m
         WHERE m.channel_id = $1 AND (m.thread_id IS NULL OR (m.also_sent_to_channel AND m.deleted_at IS NULL)) AND (m.deleted_at IS NULL OR m.reply_count > 0) AND m.created_at > $2
           AND m.conversation_id IS NOT DISTINCT FROM $4::uuid
         ORDER BY m.created_at ASC LIMIT $3`,
        [channelId, opts.after, limit + 1, conversationId],
      );
      return { messages: rows.slice(0, limit).map(toMessage), hasMore: rows.length > limit };
    }
    const rows = await this.db.unsafe<MessageRow[]>(
      `SELECT ${MESSAGE_COLS} FROM chat_messages m
       WHERE m.channel_id = $1 AND (m.thread_id IS NULL OR (m.also_sent_to_channel AND m.deleted_at IS NULL)) AND (m.deleted_at IS NULL OR m.reply_count > 0)
         AND ($2::timestamptz IS NULL OR m.created_at < $2::timestamptz)
         AND m.conversation_id IS NOT DISTINCT FROM $4::uuid
       ORDER BY m.created_at DESC LIMIT $3`,
      [channelId, opts.before ?? null, limit + 1, conversationId],
    );
    return { messages: rows.slice(0, limit).map(toMessage).reverse(), hasMore: rows.length > limit };
  }

  async getThread(rootId: Id): Promise<{ root: ChatMessage; replies: ChatMessage[] } | null> {
    const root = await this.getMessage(rootId);
    if (!root) return null;
    const realRoot = root.threadId ? await this.getMessage(root.threadId) : root;
    if (!realRoot) return null;
    const rows = await this.db.unsafe<MessageRow[]>(`SELECT ${MESSAGE_COLS} FROM chat_messages m WHERE m.thread_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at`, [realRoot.id]);
    return { root: realRoot, replies: rows.map(toMessage) };
  }

  /** Plain `@handle` → mention markup (agent slugs, then e-mail local parts of org users). */
  async resolveHandles(orgId: Id, body: string): Promise<string> {
    const handles = findPlainHandles(body);
    if (!handles.length) return body;
    const dir = new Map<string, { kind: MemberKind; id: Id; name: string }>();
    for (const u of await this.listUsers(orgId)) {
      const local = u.email.split('@')[0]?.toLowerCase();
      if (local && handles.includes(local)) dir.set(local, { kind: 'user', id: u.id, name: u.name });
    }
    for (const a of await this.listAgents(orgId)) {
      if (handles.includes(a.slug.toLowerCase())) dir.set(a.slug.toLowerCase(), { kind: 'agent', id: a.id, name: a.name });
    }
    return resolvePlainMentions(body, dir);
  }

  /** Keep only mentions of org users and org agents. */
  async filterMentions(orgId: Id, mentions: Mention[]): Promise<Mention[]> {
    if (!mentions.length) return mentions;
    const users = new Set(await this.#ctx.identity.orgMemberIds(orgId));
    const out: Mention[] = [];
    let agentIds: Set<Id> | null = null;
    for (const m of mentions) {
      if (m.kind === 'user') {
        if (users.has(m.id)) out.push(m);
      } else {
        agentIds ??= new Set((await this.listAgents(orgId)).map((a) => a.id));
        if (agentIds.has(m.id) || (await this.agentInOrg(m.id, orgId))) out.push(m);
      }
    }
    return out;
  }

  async postMessage(input: PostMessageInput): Promise<Message> {
    return this.createMessage(input);
  }

  /**
   * `deferAgentMembership`: an agent author is NOT added to the channel by this message (the chat
   * agent runner's reply placeholder; it adds the agent only once a run really started).
   */
  async createMessage(input: PostMessageInput & { alsoSendToChannel?: boolean; deferAgentMembership?: boolean }): Promise<ChatMessage> {
    const channel = await this.getChannelRow(input.channelId);
    if (!channel) throw notFound(sm('channelNotFound'));
    if (channel.archivedAt) throw badRequest(sm('channelArchived'));
    const rawBody = input.body ?? '';
    const isPlaceholder = input.metadata?.['streaming'] === true;
    const attachmentIds = input.attachmentIds ?? [];
    if (!rawBody.trim() && !isPlaceholder && attachmentIds.length === 0) throw badRequest(sm('messageCannotEmpty'));
    if (rawBody.length > MAX_BODY) throw badRequest(sm('messageTooLongMaxCharacters', { MAX_BODY }));

    const author = input.author;
    // callers acting for an org/user never reach channels outside their reach
    if (input.orgId && channel.orgId !== input.orgId) throw notFound(sm('channelNotFound'));
    if (input.onBehalfOf && author.kind !== 'user' && !(await this.canWrite(input.onBehalfOf, channel.id))) {
      throw forbidden(sm('personSenderActsCannotWriteChannel'));
    }
    if (author.kind === 'user') {
      const member = await this.getMember(channel.id, 'user', author.id);
      if (!member) {
        if (channel.kind !== 'public' || !(await this.#ctx.auth.getOrgRole(author.id, channel.orgId))) throw forbidden(sm('notMemberChannel'));
        await this.addMembers(channel.id, [{ kind: 'user', id: author.id }], author, { validated: true });
      }
    } else if (author.kind === 'agent' && !input.deferAgentMembership) {
      const member = await this.getMember(channel.id, 'agent', author.id);
      if (!member) {
        const agent = await this.#ctx.services
          .optional('agents')
          ?.getAgent(author.id)
          .catch(() => null);
        if (!agent || agent.orgId !== channel.orgId) throw forbidden(sm('agentDoesNotBelongOrganizationChannel'));
        // DMs: only agents that are part of the conversation; private channels: only for someone who may write there
        if (channel.kind === 'dm' || channel.kind === 'group_dm') throw forbidden(sm('agentNotParticipantConversation'));
        if (channel.kind === 'private' && !input.onBehalfOf) throw forbidden(sm('agentNotMemberPrivateChannel'));
        await this.addMembers(channel.id, [{ kind: 'agent', id: author.id }], { kind: 'system' }, { validated: true });
      }
    }

    let threadId: Id | null = null;
    let threadRoot: ChatMessage | null = null;
    if (input.threadId) {
      const parent = await this.getMessage(input.threadId);
      if (!parent || parent.channelId !== channel.id) throw badRequest(sm('unknownThread'));
      threadId = parent.threadId ?? parent.id;
      threadRoot = parent.threadId ? await this.getMessage(threadId) : parent;
    }
    const alsoSent = threadId !== null && input.alsoSendToChannel === true;

    // PLQ-407: the tab of a private conversation; thread replies always follow their root
    let conversationId: Id | null = threadRoot ? (threadRoot.conversationId ?? null) : (input.conversationId ?? null);
    if (conversationId && !threadRoot) {
      const conversation = await this.conversations.get(conversationId);
      if (!conversation || conversation.channelId !== channel.id) throw badRequest(sm('unknownConversation'));
      if (conversation.archivedAt && author.kind === 'user') throw badRequest(sm('conversationArchivedReopenWrite'));
      if (conversation.import && !conversation.import.continuedAt && author.kind === 'user') {
        throw badRequest(sm('claudeCodeConversationReadOnlyClick'));
      }
    }
    if (!isDirectKind(channel.kind)) conversationId = null;

    const body = isPlaceholder ? rawBody : await this.resolveHandles(channel.orgId, rawBody);
    // workflow / automation messages tagging their owner: rendered as mentions, not counted as ones
    const mentions = markAutoMentions(await this.filterMentions(channel.orgId, parseMentions(body)), autoMentionUserIds(input));

    const { message, follows, tab } = await this.db.begin(async (tx) => {
      const [row] = await tx<{ id: Id }[]>`
        INSERT INTO chat_messages (org_id, channel_id, thread_id, author_kind, author_id, body, mentions, metadata, also_sent_to_channel, conversation_id)
        VALUES (${channel.orgId}, ${channel.id}, ${threadId}, ${author.kind}, ${author.id ?? null}, ${body},
                ${tx.json(mentions as never)}, ${tx.json((input.metadata ?? {}) as never)}, ${alsoSent}, ${conversationId})
        RETURNING id`;
      if (attachmentIds.length) {
        const uploaderId = author.kind === 'user' ? author.id : (input.onBehalfOf ?? null);
        const files = await this.attachments.claim(tx, { ids: attachmentIds, orgId: channel.orgId, channelId: channel.id, messageId: row!.id, uploaderId });
        await tx`UPDATE chat_messages SET attachments = ${tx.json(files as never)} WHERE id = ${row!.id}`;
      }
      if (threadId) {
        await tx`
          UPDATE chat_messages SET
            reply_count = (SELECT count(*)::int FROM chat_messages r WHERE r.thread_id = ${threadId} AND r.deleted_at IS NULL),
            last_reply_at = clock_timestamp()
          WHERE id = ${threadId}`;
      }
      // temporary channels: people and agents talking keep the channel alive
      if (author.kind !== 'system' && !isPlaceholder && channel.ttlDays != null) await tx`UPDATE chat_channels SET last_activity_at = now() WHERE id = ${channel.id} AND ttl_days IS NOT NULL`;
      const msg = (await this.getMessage(row!.id, tx))!;
      const tab = conversationId
        ? await this.conversations.onMessage(tx, {
            conversationId,
            authorUserId: author.kind === 'user' ? author.id : null,
            body,
            createdAt: msg.createdAt,
            topLevel: threadId === null,
            placeholder: isPlaceholder,
          })
        : null;
      if (author.kind === 'user' && !conversationId) {
        await tx`
          UPDATE chat_channel_members SET last_read_at = GREATEST(coalesce(last_read_at, '-infinity'), ${msg.createdAt}::timestamptz)
          WHERE channel_id = ${channel.id} AND member_kind = 'user' AND member_id = ${author.id}`;
      }
      // auto-follow: the author of the reply, the person who started the thread, people mentioned in it
      let follows: Awaited<ReturnType<ChatNotificationPrefs['autoFollow']>> = [];
      if (threadId && !isPlaceholder) {
        const ids = new Set<Id>(realUserMentions(mentions));
        if (author.kind === 'user') ids.add(author.id);
        if (threadRoot?.author.kind === 'user') ids.add(threadRoot.author.id);
        if (channel.kind !== 'public') {
          const members = new Set(await this.#memberUserIds(channel.id, tx));
          for (const id of ids) if (!members.has(id)) ids.delete(id);
        }
        follows = await this.prefs.autoFollow(channel.id, threadId, ids, tx);
      }
      return { message: msg, follows, tab };
    });

    await this.#ctx.bus.emit('chat.message.created', { message }, { audience: this.audience(channel) });
    if (threadId) {
      const root = await this.getMessage(threadId);
      if (root) await this.#ctx.bus.emit('chat.message.updated', { message: root }, { audience: this.audience(channel) });
    }
    if (tab?.changed) await this.#ctx.bus.emit('chat.conversation.updated', { conversation: tab.changed }, { audience: this.audience(channel) });
    else if (tab?.reopenedFor.length && conversationId) {
      const conversation = await this.conversations.get(conversationId);
      if (conversation) await this.#ctx.bus.emit('chat.conversation.updated', { conversation }, { audience: { users: tab.reopenedFor } });
    }
    // (clients move the TTL countdown of temporary channels themselves on chat.message.created)
    if (follows.length) await this.prefs.emitSubscriptions(follows);
    if (!isPlaceholder) await this.notify(channel, message, mentions);
    return message;
  }

  async #memberUserIds(channelId: Id, db: Queryable = this.db): Promise<Id[]> {
    const rows = await db<{ memberId: Id }[]>`
      SELECT member_id FROM chat_channel_members WHERE channel_id = ${channelId} AND member_kind = 'user'`;
    return rows.map((r) => r.memberId);
  }

  /**
   * Notifications for a new (or finalized / edited) message, quiet by default (PLAN §15.1 p.6):
   * real @mentions, DMs, replies in followed threads and channels set to "all"; `none` mutes
   * everything. `onlyMentions` (edits) notifies newly added mentions only. Every payload carries
   * `activeElsewhere` / `activeClientIds` so clients hold native popups back when the person is
   * active on another device.
   */
  async notify(channel: ChannelRow, message: Message, mentions: Mention[], opts: { dms?: boolean; onlyMentions?: boolean } = {}): Promise<void> {
    const authorId = message.author.kind === 'user' ? message.author.id : null;
    const mentioned = new Set(realUserMentions(mentions));
    const onlyMentions = opts.onlyMentions === true || opts.dms === false;
    const direct = channel.kind === 'dm' || channel.kind === 'group_dm';
    const isThreadReply = message.threadId !== null && message.alsoSentToChannel !== true;

    const members = await this.#memberUserIds(channel.id);
    const memberSet = new Set(members);
    const candidates = new Set<Id>(mentioned);
    if (!onlyMentions) for (const uid of members) candidates.add(uid);
    // PLQ-432: a choice card / decision addressed to a person always reaches them as a decision
    const waitingFor = onlyMentions ? null : waitingAddressee(message);
    if (waitingFor) candidates.add(waitingFor);
    candidates.delete(authorId ?? '');
    if (!candidates.size) return;

    const [levels, threadStates] = await Promise.all([this.prefs.levels(channel.id), message.threadId ? this.prefs.threadStates(message.threadId) : Promise.resolve(new Map<Id, never>())]);
    let name: string | null = null;
    const link = messageLink(message);
    const body = previewText(message.body);

    for (const uid of candidates) {
      const isMention = mentioned.has(uid);
      // private conversations: only members hear about them
      if (channel.kind !== 'public' && !memberSet.has(uid)) continue;
      if (uid === waitingFor) {
        // the waiting-on-a-person sound and the Notice Island, whatever the channel's level (never quiet)
        const settings = await this.#ctx.identity.getSettings(uid);
        if (settings.notifications?.approvals === false) continue;
        name ??= (await this.nameResolver(channel.orgId, [message.author]))(message.author);
        const notification: HiveNotification & ChatNotificationHints = {
          id: crypto.randomUUID(),
          kind: 'approval',
          // PLQ-485 (D42): in the recipient's language
          title: renderServerMessage(serverLocaleOf(settings), direct ? sm('notify.waitingDecision', { name }) : sm('notify.waitingDecisionIn', { name, channel: channel.name })),
          body: previewText(messageChoices(message.metadata)?.question ?? message.body),
          link,
          createdAt: message.createdAt,
          ...this.activity.hints(uid),
        };
        await this.#ctx.bus.emit('notification', { notification }, { audience: { users: [uid] } });
        await this.#ctx.bus.emit('inbox.changed', { userId: uid }, { audience: { users: [uid] } });
        continue;
      }
      const level = levels.get(uid);
      const threadState = message.threadId ? threadStates.get(uid) : undefined;
      const base = { channelKind: channel.kind, mentioned: isMention, isAuthor: uid === authorId, ...(level ? { level } : {}), ...(threadState ? { threadState } : {}) };
      // a reply "also sent to the channel" reaches both the channel's and the thread's followers
      const asThread = message.threadId !== null && shouldNotify({ ...base, isThreadReply: true });
      const asMessage = isThreadReply ? asThread : shouldNotify({ ...base, isThreadReply: false }) || asThread;
      if (!asMessage) continue;
      const kind: HiveNotification['kind'] = isMention ? 'mention' : isThreadReply || (asThread && threadState === 'following') ? 'thread' : direct ? 'dm' : 'system';
      // replies of agents in a DM: the unread badge is enough while the user is actively online; no
      // popup or toast, only the (client-side) notification sound
      const quiet = kind === 'dm' && message.author.kind === 'agent' && this.#ctx.presence.status(uid) === 'online';
      const settings = await this.#ctx.identity.getSettings(uid);
      if (kind === 'mention' && settings.notifications?.mentions === false) continue;
      if (kind === 'dm' && settings.notifications?.dms === false) continue;
      name ??= (await this.nameResolver(channel.orgId, [message.author]))(message.author);
      // PLQ-485 (D42): in the recipient's language
      const title = renderServerMessage(
        serverLocaleOf(settings),
        kind === 'mention'
          ? direct
            ? sm('notify.mentionedInDm', { name })
            : sm('notify.mentionedIn', { name, channel: channel.name })
          : kind === 'dm'
            ? sm('notify.wroteToYou', { name })
            : kind === 'thread'
              ? direct
                ? sm('notify.repliedInThreadDm', { name })
                : sm('notify.repliedInThread', { name, channel: channel.name })
              : sm('notify.wroteIn', { name, channel: channel.name }),
      );
      const notification: HiveNotification & ChatNotificationHints = {
        id: crypto.randomUUID(),
        kind,
        title,
        body,
        link,
        createdAt: message.createdAt,
        ...this.activity.hints(uid),
      };
      await this.#ctx.bus.emit(quiet ? 'notification.quiet' : 'notification', { notification }, { audience: { users: [uid] } });
    }
  }

  /** Merge keys into a message's metadata without broadcasting (the agent reply's `runId` while it streams): internal. */
  async mergeMessageMetadata(messageId: Id, metadata: JsonObject): Promise<void> {
    await this.db`UPDATE chat_messages SET metadata = metadata || ${this.db.json(metadata as never)} WHERE id = ${messageId} AND deleted_at IS NULL`;
  }

  /** U5: questions agents asked `personId` recently, only from conversations `viewerId` can read. */
  async agentQuestionsFor(input: { orgId: Id; personId: Id; viewerId: Id; since: Date; answeredSince: Date; limit: number }): Promise<ChatQuestion[]> {
    if (!isUuid(input.orgId) || !isUuid(input.personId) || !isUuid(input.viewerId)) return [];
    return agentQuestionsFor(this.db, input);
  }

  /** Merge metadata into a message and tell the clients on screen (internal, no permission checks). */
  async annotateMessage(messageId: Id, metadata: JsonObject): Promise<void> {
    await this.mergeMessageMetadata(messageId, metadata);
    const message = await this.getMessage(messageId);
    if (!message || message.deletedAt) return;
    const channel = await this.getChannelRow(message.channelId);
    if (channel) await this.#ctx.bus.emit('chat.message.updated', { message }, { audience: this.audience(channel) });
  }

  /** Did the agent run post a choice card (hive tool `ask_choices`)? */
  async runPostedChoices(runId: Id): Promise<boolean> {
    const [row] = await this.db<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM chat_messages WHERE metadata->>'agentRunId' = ${runId} AND metadata ? 'choices' AND deleted_at IS NULL) AS found`;
    return row?.found ?? false;
  }

  /** Remove an agent reply placeholder that ended up empty: internal, no permission checks. */
  async discardPlaceholder(messageId: Id): Promise<void> {
    const existing = await this.getMessage(messageId);
    if (!existing || existing.deletedAt) return;
    const channel = (await this.getChannelRow(existing.channelId))!;
    await this.db.begin(async (tx) => {
      await tx`DELETE FROM chat_messages WHERE id = ${messageId}`;
      if (existing.threadId)
        await tx`UPDATE chat_messages SET reply_count = (SELECT count(*)::int FROM chat_messages r WHERE r.thread_id = ${existing.threadId} AND r.deleted_at IS NULL)
          WHERE id = ${existing.threadId}`;
    });
    await this.#ctx.bus.emit('chat.message.deleted', { channelId: existing.channelId, messageId, threadId: existing.threadId }, { audience: this.audience(channel) });
    if (existing.threadId) {
      const root = await this.getMessage(existing.threadId);
      if (root) await this.#ctx.bus.emit('chat.message.updated', { message: root }, { audience: this.audience(channel) });
    }
  }

  /** Replace the body of a message (agent streaming finalize): internal, no permission checks. */
  async finalizeMessage(messageId: Id, body: string, metadata: JsonObject): Promise<ChatMessage | null> {
    const existing = await this.getMessage(messageId);
    if (!existing) return null;
    const channel = (await this.getChannelRow(existing.channelId))!;
    const resolved = await this.resolveHandles(channel.orgId, body.slice(0, MAX_BODY));
    const mentions = await this.filterMentions(channel.orgId, parseMentions(resolved));
    await this.db`
      UPDATE chat_messages SET body = ${resolved}, mentions = ${this.db.json(mentions as never)},
        metadata = metadata || ${this.db.json(metadata as never)}
      WHERE id = ${messageId} AND deleted_at IS NULL`;
    // an agent answering keeps a temporary channel alive (the placeholder did not count)
    if (channel.ttlDays != null) await this.db`UPDATE chat_channels SET last_activity_at = now() WHERE id = ${channel.id} AND ttl_days IS NOT NULL AND archived_at IS NULL`;
    const message = (await this.getMessage(messageId))!;
    await this.#ctx.bus.emit('chat.message.updated', { message }, { audience: this.audience(channel) });
    await this.notify(channel, message, mentions);
    return message;
  }

  async editMessage(userId: Id, messageId: Id, body: string): Promise<ChatMessage> {
    const existing = await this.getMessage(messageId);
    if (!existing || existing.deletedAt) throw notFound(sm('messageNotFound'));
    const a = await this.requireRead(userId, existing.channelId);
    if (existing.author.kind !== 'user' || existing.author.id !== userId) throw forbidden(sm('editOnlyOwnMessages'));
    if (a.channel.archivedAt) throw badRequest(sm('channelArchived'));
    if (!body.trim() && existing.attachments.length === 0) throw badRequest(sm('messageCannotEmpty'));
    if (body.length > MAX_BODY) throw badRequest(sm('messageTooLongMaxCharacters', { MAX_BODY }));
    const resolved = await this.resolveHandles(a.channel.orgId, body);
    const mentions = await this.filterMentions(a.channel.orgId, parseMentions(resolved));
    await this.db`
      UPDATE chat_messages SET body = ${resolved}, mentions = ${this.db.json(mentions as never)}, edited_at = now()
      WHERE id = ${messageId}`;
    const message = (await this.getMessage(messageId))!;
    await this.#ctx.bus.emit('chat.message.updated', { message }, { audience: this.audience(a.channel) });
    const before = new Set(existing.mentions.map((m) => `${m.kind}:${m.id}`));
    const added = mentions.filter((m) => !before.has(`${m.kind}:${m.id}`));
    if (added.length) await this.notify(a.channel, message, added, { onlyMentions: true });
    return message;
  }

  async deleteMessage(userId: Id, messageId: Id): Promise<void> {
    const existing = await this.getMessage(messageId);
    if (!existing || existing.deletedAt) throw notFound(sm('messageNotFound'));
    const a = await this.requireRead(userId, existing.channelId);
    const own = existing.author.kind === 'user' && existing.author.id === userId;
    const moderator = roleAtLeast(a.orgRole!, 'admin') || (existing.author.kind !== 'user' && (a.canManage || a.member !== null));
    if (!own && !moderator) throw forbidden(sm('cannotDeleteMessage'));
    const revoked = await this.db.begin(async (tx) => {
      await tx`UPDATE chat_messages SET deleted_at = now(), body = '', mentions = '[]'::jsonb, attachments = '[]'::jsonb WHERE id = ${messageId}`;
      const shas = await this.attachments.revokeForMessage(messageId, tx);
      await tx`DELETE FROM chat_reactions WHERE message_id = ${messageId}`;
      if (existing.threadId)
        await tx`UPDATE chat_messages SET reply_count = (SELECT count(*)::int FROM chat_messages r WHERE r.thread_id = ${existing.threadId} AND r.deleted_at IS NULL)
                 WHERE id = ${existing.threadId}`;
      return shas;
    });
    await this.attachments.removeBlobsIfUnreferenced(revoked);
    await this.reminders.cancelForMessage(messageId);
    await this.#ctx.audit({ orgId: a.channel.orgId, actor: { kind: 'user', id: userId }, action: 'chat.message.delete', target: `message:${messageId}`, data: { own, attachments: revoked.length } });
    await this.#ctx.bus.emit('chat.message.deleted', { channelId: existing.channelId, messageId, threadId: existing.threadId }, { audience: this.audience(a.channel) });
    if (existing.threadId) {
      const root = await this.getMessage(existing.threadId);
      if (root) await this.#ctx.bus.emit('chat.message.updated', { message: root }, { audience: this.audience(a.channel) });
    }
  }

  async toggleReaction(userId: Id, messageId: Id, emoji: string): Promise<Reaction[]> {
    const msg = await this.getMessage(messageId);
    if (!msg || msg.deletedAt) throw notFound(sm('messageNotFound'));
    const a = await this.requireRead(userId, msg.channelId);
    if (!a.canWrite) throw forbidden(sm('cannotReactChannel'));
    const e = emoji.trim();
    if (!e || e.length > 64 || /\s/.test(e)) throw badRequest(sm('invalidReaction'));
    const removed = await this.db`DELETE FROM chat_reactions WHERE message_id = ${messageId} AND user_id = ${userId} AND emoji = ${e}`;
    if (removed.count === 0) {
      const [stat] = await this.db<{ n: number }[]>`SELECT count(DISTINCT emoji)::int AS n FROM chat_reactions WHERE message_id = ${messageId}`;
      if ((stat?.n ?? 0) >= 30) throw badRequest(sm('tooManyDifferentReactions'));
      await this.db`INSERT INTO chat_reactions (message_id, user_id, emoji) VALUES (${messageId}, ${userId}, ${e}) ON CONFLICT DO NOTHING`;
    }
    const reactions = (await this.getMessage(messageId))!.reactions;
    await this.#ctx.bus.emit('chat.reaction.changed', { channelId: msg.channelId, messageId, reactions }, { audience: this.audience(a.channel) });
    return reactions;
  }

  /**
   * `conversationId`: mark a tab of a private conversation read (absent = the main tab / channel);
   * `allTabs`: the main tab and every tab of the DM (Esc "mark as read").
   */
  async markRead(userId: Id, channelId: Id, at?: string, conversationId?: Id | null, allTabs = false): Promise<{ unread: number; mentions: number; lastReadAt: string | null }> {
    const a = await this.requireRead(userId, channelId);
    if (!a.member) return { unread: 0, mentions: 0, lastReadAt: null };
    if (conversationId) {
      const conversation = await this.conversations.get(conversationId);
      if (!conversation || conversation.channelId !== channelId) throw badRequest(sm('unknownConversation'));
      await this.conversations.markRead(userId, conversationId, at ?? null);
      const counts = await this.unreadFor(userId, channelId);
      await this.#ctx.bus.emit('chat.unread.changed', { channelId, ...counts }, { audience: { users: [userId] } });
      return { ...counts, lastReadAt: at ?? this.now().toISOString() };
    }
    if (allTabs && isDirectKind(a.channel.kind)) {
      await this.db`
        INSERT INTO chat_conversation_members (conversation_id, user_id, last_read_at)
        SELECT id, ${userId}, coalesce(${at ?? null}::timestamptz, now()) FROM chat_conversations WHERE channel_id = ${channelId}
        ON CONFLICT (conversation_id, user_id) DO UPDATE
          SET last_read_at = GREATEST(coalesce(chat_conversation_members.last_read_at, '-infinity'), EXCLUDED.last_read_at)`;
    }
    const [row] = await this.db<{ lastReadAt: string | null }[]>`
      UPDATE chat_channel_members SET last_read_at = GREATEST(coalesce(last_read_at, '-infinity'), coalesce(${at ?? null}::timestamptz, now()))
      WHERE channel_id = ${channelId} AND member_kind = 'user' AND member_id = ${userId}
      RETURNING last_read_at`;
    const counts = await this.unreadFor(userId, channelId);
    await this.#ctx.bus.emit('chat.unread.changed', { channelId, ...counts }, { audience: { users: [userId] } });
    return { ...counts, lastReadAt: row?.lastReadAt ?? null };
  }

  // ------------------------------------------------------------------------------------------
  // search & transcripts
  // ------------------------------------------------------------------------------------------

  /**
   * Full-text + operator search over the messages the user can read: public channels and the
   * channels / DMs they are a member of (org admins get no extra access to private content).
   * `query` may carry operators (`has:link`, `is:wątek`, `after:7d` …); `filters` adds the ones the
   * client resolved to ids (`from`, `in`); see packages/contracts/src/chat-search.ts. Without
   * words the newest matching messages come first.
   */
  async search(userId: Id, orgId: Id, query: string, opts: { channelId?: Id; limit?: number; filters?: Omit<ChatSearchParams, 'q' | 'limit' | 'channelId'> } = {}): Promise<SearchHit[]> {
    const f = chatSearchFilters({ ...(opts.filters ?? {}), q: query.slice(0, 300), ...(opts.channelId ? { channelId: opts.channelId } : {}) }, this.now());
    if (isEmptyChatSearch(f)) return [];
    if (f.after && f.before && f.after >= f.before) return [];
    const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
    const params: unknown[] = [userId, orgId, limit];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };

    // tsquery: prefix-matched words AND "phrases" AND NOT exclusions
    const positive: string[] = [];
    const prefix = f.terms.length ? prefixTsQuery(f.terms.join(' ')) : null;
    if (prefix) positive.push(`to_tsquery('hive', ${p(prefix)}::text)`);
    for (const ph of f.phrases.slice(0, 6)) positive.push(`phraseto_tsquery('hive', ${p(ph)}::text)`);
    const negative = f.excludes.slice(0, 8).map((ex) => `!! phraseto_tsquery('hive', ${p(ex)}::text)`);
    const hasText = positive.length > 0;
    const tsq = [...positive, ...negative].join(' && ');

    const where: string[] = ['m.org_id = $2::uuid', 'm.deleted_at IS NULL', "(c.kind = 'public' OR cm.member_id IS NOT NULL)"];
    if (tsq) where.push(hasText ? '(m.search @@ q.tsq OR fa.ids IS NOT NULL)' : 'm.search @@ q.tsq');
    if (f.channelIds.length) where.push(`m.channel_id = ANY(${p(f.channelIds)}::uuid[])`);
    if (f.from.length) {
      const users = f.from.filter((a) => a.kind === 'user').map((a) => a.id);
      const agents = f.from.filter((a) => a.kind === 'agent').map((a) => a.id);
      const or: string[] = [];
      if (users.length) or.push(`(m.author_kind = 'user' AND m.author_id = ANY(${p(users)}::uuid[]))`);
      if (agents.length) or.push(`(m.author_kind = 'agent' AND m.author_id = ANY(${p(agents)}::uuid[]))`);
      where.push(`(${or.join(' OR ')})`);
    }
    if (f.after) where.push(`m.created_at >= ${p(f.after.toISOString())}::timestamptz`);
    if (f.before) where.push(`m.created_at < ${p(f.before.toISOString())}::timestamptz`);
    for (const h of f.has) {
      if (h === 'link') where.push(`m.body ~* 'https?://'`);
      else if (h === 'wzmianka') where.push(`m.mentions <> '[]'::jsonb`);
      else if (h === 'zadanie') where.push(`EXISTS (SELECT 1 FROM chat_messages t WHERE t.thread_id = m.id AND (t.metadata ->> 'kind') = 'task_created' AND t.deleted_at IS NULL)`);
      else where.push(`EXISTS (SELECT 1 FROM chat_attachments a WHERE a.message_id = m.id AND a.deleted_at IS NULL${h === 'obraz' ? ` AND a.mime_type LIKE 'image/%'` : ''})`);
    }
    let tabJoin = '';
    for (const i of f.is) {
      if (i === 'wątek') where.push('(m.thread_id IS NOT NULL OR m.reply_count > 0)');
      else {
        // same rule as the unread badge (SUMMARY_SELECT): top level, per tab, not my own
        tabJoin = TAB_READ_JOIN;
        where.push(`cm.member_id IS NOT NULL AND (m.thread_id IS NULL OR m.also_sent_to_channel) AND ${TAB_READ_SQL} AND NOT (m.author_kind = 'user' AND m.author_id = $1::uuid)`);
      }
    }

    const rows = await this.db.unsafe<(MessageRow & { cName: string; cKind: ChannelKind; snippet: string; rank: number; matchedAttachmentIds: Id[] })[]>(
      `${tsq ? `WITH q AS (SELECT ${tsq} AS tsq)` : ''}
       SELECT ${MESSAGE_COLS}, c.name AS c_name, c.kind AS c_kind,
              ${hasText ? `ts_headline('hive', m.body, q.tsq, 'StartSel=<mark>, StopSel=</mark>, MaxFragments=2, MaxWords=24, MinWords=8')` : 'left(m.body, 280)'} AS snippet,
              ${hasText ? 'ts_rank(m.search, q.tsq) + coalesce(fa.rank, 0)' : '0'} AS rank,
              ${hasText ? `coalesce(fa.ids, '[]'::jsonb)` : `'[]'::jsonb`} AS matched_attachment_ids
       FROM chat_messages m
       JOIN chat_channels c ON c.id = m.channel_id
       LEFT JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $1::uuid
       ${tabJoin}
       ${tsq ? 'CROSS JOIN q' : ''}
       ${
         hasText
           ? `LEFT JOIN LATERAL (
         SELECT jsonb_agg(a.id ORDER BY a.position) AS ids, max(ts_rank(a.search, q.tsq)) AS rank
         FROM chat_attachments a WHERE a.message_id = m.id AND a.deleted_at IS NULL AND a.search @@ q.tsq
       ) fa ON true`
           : ''
       }
       WHERE ${where.join(' AND ')}
       ORDER BY ${hasText ? 'rank DESC, ' : ''}m.created_at DESC
       LIMIT $3`,
      params as never[],
    );
    return rows.map((r) => ({
      message: toMessage(r),
      channel: { id: r.channelId, name: r.cName, kind: r.cKind },
      snippet: stripMarkupInSnippet(r.snippet),
      rank: Number(r.rank),
      matchedAttachmentIds: r.matchedAttachmentIds ?? [],
    }));
  }

  async getThreadTranscript(input: { messageId: Id; includeThread?: boolean }): Promise<Transcript> {
    const message = await this.getMessage(input.messageId);
    if (!message) throw notFound(sm('messageNotFound'));
    const channel = (await this.getChannelRow(message.channelId))!;
    let messages: Message[] = [message];
    let threadId: Id | null = message.threadId;
    if (input.includeThread !== false && (message.threadId || message.replyCount > 0)) {
      const thread = await this.getThread(message.threadId ?? message.id);
      if (thread) {
        messages = [thread.root, ...thread.replies];
        threadId = thread.root.id;
      }
    }
    const nameOf = await this.nameResolver(
      channel.orgId,
      messages.map((m) => m.author),
    );
    const channelName = channel.kind === 'public' || channel.kind === 'private' ? `#${channel.name}` : 'a direct message';
    return { channelId: channel.id, threadId, messages, markdown: renderTranscript(messages, { nameOf, channelName }) };
  }

  /**
   * Last `limit` messages of a channel (top level) or a whole thread: agent context. In a
   * private conversation only the tab `conversationId` (null = the main tab) is included.
   */
  async recentContext(channelId: Id, threadId: Id | null, limit = 30, conversationId: Id | null = null): Promise<Message[]> {
    if (threadId) {
      const t = await this.getThread(threadId);
      return t ? [t.root, ...t.replies].slice(-limit) : [];
    }
    return (await this.listMessages(channelId, { limit, conversationId })).messages.filter((m) => !m.deletedAt);
  }
}

// ---------------------------------------------------------------------------------------------

interface SummaryExtra {
  notificationLevel: ChannelNotificationLevel | null;
  isMember: boolean;
  myRole: ChannelMemberRole | null;
  lastReadAt: string | null;
  unread: number;
  mentions: number;
  lastMessageAt: string | null;
  memberCount: number;
}

/**
 * PLQ-407: unread of a private conversation = main tab (read position of the channel membership)
 * + every open tab (its own read position, per person); archived tabs do not count.
 */
const TAB_READ_JOIN = `LEFT JOIN chat_conversations cv ON cv.id = m.conversation_id
    LEFT JOIN chat_conversation_members ccm ON ccm.conversation_id = m.conversation_id AND ccm.user_id = $1::uuid`;
const TAB_READ_SQL = `cv.archived_at IS NULL
      AND m.created_at > coalesce(CASE WHEN m.conversation_id IS NULL THEN cm.last_read_at ELSE ccm.last_read_at END, '-infinity')`;

/** Deep link of a message: channel, tab (`c`), thread and the message itself. */
/** The person an open choice card / decision request waits for (null: anyone, answered, closed or not a card). */
export function waitingAddressee(message: Pick<Message, 'author' | 'metadata'>, now: Date = new Date()): Id | null {
  const choices = messageChoices(message.metadata);
  if (!choices?.addressedTo || choices.answer || choices.decision?.cancelled || choicesExpired(choices, now)) return null;
  // only cards the server posted: an agent's `ask_choices` or a decision request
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

/** expects aliases c (channel) and cm (my membership, may be NULL via LEFT JOIN) and $1 = user id */
const SUMMARY_SELECT = `SELECT ${CHANNEL_COLS},
  (cm.member_id IS NOT NULL) AS is_member,
  cm.role AS my_role,
  cm.notification_level,
  cm.last_read_at,
  CASE WHEN cm.member_id IS NULL THEN 0 ELSE (
    SELECT count(*)::int FROM chat_messages m ${TAB_READ_JOIN}
    WHERE m.channel_id = c.id AND (m.thread_id IS NULL OR m.also_sent_to_channel) AND m.deleted_at IS NULL
      AND ${TAB_READ_SQL}
      AND NOT (m.author_kind = 'user' AND m.author_id = $1::uuid)
      AND NOT (m.metadata @> '{"streaming": true}'::jsonb)
  ) END AS unread,
  CASE WHEN cm.member_id IS NULL THEN 0 ELSE (
    SELECT count(*)::int FROM chat_messages m ${TAB_READ_JOIN}
    WHERE m.channel_id = c.id AND m.deleted_at IS NULL
      AND ${TAB_READ_SQL}
      AND m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $1::text))
      AND NOT m.mentions @> jsonb_build_array(jsonb_build_object('kind', 'user', 'id', $1::text, 'auto', true))
  ) END AS mentions,
  (SELECT max(m.created_at) FROM chat_messages m WHERE m.channel_id = c.id AND m.deleted_at IS NULL) AS last_message_at,
  (SELECT count(*)::int FROM chat_channel_members x WHERE x.channel_id = c.id) AS member_count`;

function toSummary(r: ChannelRow & SummaryExtra): ChannelSummary {
  return {
    ...toChannel(r),
    isDefault: r.isDefault,
    isMember: r.isMember,
    myRole: r.myRole,
    lastReadAt: r.lastReadAt,
    unread: r.unread,
    mentions: r.mentions,
    lastMessageAt: r.lastMessageAt,
    memberCount: r.memberCount,
    notificationLevel: r.notificationLevel ?? defaultNotificationLevel(r.kind),
    notificationLevelExplicit: r.notificationLevel != null,
  };
}

function dedupeMentions(list: Mention[]): Mention[] {
  const seen = new Set<string>();
  return list.filter((m) => {
    const k = `${m.kind}:${m.id.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function asArray(a: Audience) {
  return Array.isArray(a) ? a : [a];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}

/**
 * Plain queries ("deplo plan") become prefix queries (`deplo:* & plan:*`) so partial words and
 * Polish inflections match; queries using web-search syntax (quotes, OR, -exclusion) return null
 * and go through websearch_to_tsquery.
 */
export function prefixTsQuery(q: string): string | null {
  if (/["]|\bOR\b|(^|\s)-\S/.test(q)) return null;
  const words = q
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}_]/gu, ''))
    .filter(Boolean)
    .slice(0, 12);
  return words.length ? words.map((w) => `${w}:*`).join(' & ') : null;
}

/** ts_headline keeps the raw markup; show "@Name" instead of "@[Name](user:…)". */
function stripMarkupInSnippet(s: string): string {
  return s.replace(/@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi, '@$1');
}
