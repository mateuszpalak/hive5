import {
  MAX_CHANNEL_TTL_DAYS,
  MIN_CHANNEL_TTL_DAYS,
  chatPreviewText,
  defaultNotificationLevel,
  type Channel,
  type ChannelKind,
  type ChannelNotificationLevel,
  type ChannelSummary as ContractChannelSummary,
  type ChatLastMessage,
  type Id,
  type JsonObject,
  type Mention,
  type MemberKind,
  isUuid,
} from '@hive/contracts';
import type { Queryable, ServerMessage } from '../../../sdk.ts';
import { badRequest, forbidden, projectArchived, renderServerMessage, sm } from '../../../sdk.ts';
import type { ChannelMemberRole, ChannelRow, ChannelSummary } from '../types.ts';
import type { ChatDeps } from './access.ts';
import { CHANNEL_COLS, DEFAULT_CHANNEL_NAME, TAB_READ_JOIN, TAB_READ_SQL, bindDeps, dmKey, isUniqueViolation, normalizeChannelName, systemI18n, toChannel, type ChatMessage } from './core.ts';
import { validateMembers } from './members.ts';

const DEFAULT_CHANNEL_NAMES = [DEFAULT_CHANNEL_NAME, 'ogólny'];
const CHANNEL_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,79}$/u;

const EXPIRED_SQL = (now: string) => `c.ttl_days IS NOT NULL AND c.archived_at IS NULL AND NOT c.is_default
  AND coalesce(c.last_activity_at, c.created_at) + make_interval(days => c.ttl_days) <= ${now}`;

const TTL_RE_MSG = sm('channelTtlRange', { min: MIN_CHANNEL_TTL_DAYS, max: MAX_CHANNEL_TTL_DAYS });

function checkTtl(ttlDays: number | null | undefined): void {
  if (ttlDays === null || ttlDays === undefined) return;
  if (!Number.isInteger(ttlDays) || ttlDays < MIN_CHANNEL_TTL_DAYS || ttlDays > MAX_CHANNEL_TTL_DAYS) throw badRequest(TTL_RE_MSG);
}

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

async function listChannels(d: ChatDeps, orgId: Id): Promise<ContractChannelSummary[]> {
  if (!isUuid(orgId)) return [];
  return d.ctx.db<ContractChannelSummary[]>`
      SELECT id, name, kind, project_id FROM chat_channels
      WHERE org_id = ${orgId} AND kind IN ('public', 'private') AND archived_at IS NULL
      ORDER BY lower(name)`;
}

async function freeDefaultName(sql: Queryable, orgId: Id): Promise<string> {
  const rows = await sql<{ name: string }[]>`
      SELECT lower(name) AS name FROM chat_channels
      WHERE org_id = ${orgId} AND kind IN ('public', 'private') AND archived_at IS NULL AND starts_with(lower(name), ${DEFAULT_CHANNEL_NAME})`;
  const taken = new Set(rows.map((r) => r.name));
  if (!taken.has(DEFAULT_CHANNEL_NAME)) return DEFAULT_CHANNEL_NAME;
  let suffix = 2;
  while (taken.has(`${DEFAULT_CHANNEL_NAME}-${suffix}`)) suffix += 1;
  return `${DEFAULT_CHANNEL_NAME}-${suffix}`;
}

async function ensureDefaults(d: ChatDeps, orgId: Id, userId: Id): Promise<void> {
  const joined = await d.ctx.db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`chat-defaults:${orgId}`}))`;
    const [existing] = await tx<{ id: Id }[]>`
        SELECT id FROM chat_channels WHERE org_id = ${orgId} AND is_default AND archived_at IS NULL LIMIT 1`;
    if (!existing) {
      const [byName] = await tx<{ id: Id }[]>`
          SELECT id FROM chat_channels
          WHERE org_id = ${orgId} AND kind = 'public' AND lower(name) = ANY(${DEFAULT_CHANNEL_NAMES}::text[]) AND archived_at IS NULL
          ORDER BY lower(name) = ${DEFAULT_CHANNEL_NAME} DESC, created_at
          LIMIT 1`;
      if (byName) await tx`UPDATE chat_channels SET is_default = true WHERE id = ${byName.id}`;
      else {
        const name = await freeDefaultName(tx, orgId);
        const topic = renderServerMessage(await d.ctx.identity.localeOf(userId), sm('seed.defaultChannelTopic'));
        await tx`
            INSERT INTO chat_channels (org_id, kind, name, topic, is_default, created_by)
            VALUES (${orgId}, 'public', ${name}, ${topic}, true, ${userId})`;
      }
    }
    const added = await tx`
        INSERT INTO chat_channel_members (channel_id, member_kind, member_id, last_read_at)
        SELECT c.id, 'user', ${userId}, now() FROM chat_channels c
        WHERE c.org_id = ${orgId} AND c.is_default AND c.archived_at IS NULL
        ON CONFLICT DO NOTHING`;
    return added.count;
  });
  if (joined > 0) d.self.audienceCache.invalidate();
}

async function createChannel(
  d: ChatDeps,
  input: {
    orgId: Id;
    userId: Id;
    name: string;
    kind: 'public' | 'private';
    topic?: string;
    projectId?: Id | null;
    members?: Mention[];
    ttlDays?: number | null;
    templateSlug?: string | null;
  },
): Promise<ChannelSummary> {
  const name = normalizeChannelName(input.name);
  if (!CHANNEL_NAME_RE.test(name)) throw badRequest(sm('channelNameMayContainLettersDigits'));
  checkTtl(input.ttlDays);
  if (input.projectId) {
    const project = await d.ctx.identity.getProject(input.projectId);
    if (!project || project.orgId !== input.orgId) throw badRequest(sm('unknownProject'));
    if (project.archivedAt) throw projectArchived();
  }
  const extra = await validateMembers(d, input.orgId, input.members ?? []);
  let channel: ChannelRow;
  try {
    channel = await d.ctx.db.begin(async (tx) => {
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
  await d.ctx.audit({
    orgId: input.orgId,
    actor: { kind: 'user', id: input.userId },
    action: 'chat.channel.create',
    target: `channel:${channel.id}`,
    data: { name, kind: input.kind, ttlDays: input.ttlDays ?? null },
  });
  await d.ctx.bus.emit('chat.channel.created', { channel: toChannel(channel) }, { audience: d.self.channelEventAudience(channel) });
  return (await summaryFor(d, input.userId, channel.id))!;
}

async function updateChannel(
  d: ChatDeps,
  userId: Id,
  channelId: Id,
  patch: { name?: string; topic?: string; archived?: boolean; projectId?: Id | null; ttlDays?: number | null },
): Promise<ChannelSummary> {
  const a = await d.self.requireRead(userId, channelId);
  if (!a.canManage) throw forbidden(sm('cannotManageChannel'));
  const sets: Record<string, unknown> = {};
  let archiveChange: 'archived' | 'restored' | null = null;
  if (patch.ttlDays !== undefined && patch.ttlDays !== (a.channel.ttlDays ?? null)) {
    checkTtl(patch.ttlDays);
    if (patch.ttlDays !== null && a.channel.isDefault) throw badRequest(sm('defaultChannelCannotTemporary'));
    sets['ttlDays'] = patch.ttlDays;
    sets['lastActivityAt'] = patch.ttlDays === null ? null : d.self.now().toISOString();
  }
  if (patch.name !== undefined) {
    const name = normalizeChannelName(patch.name);
    if (!CHANNEL_NAME_RE.test(name)) throw badRequest(sm('channelNameMayContainLettersDigits'));
    sets['name'] = name;
  }
  if (patch.topic !== undefined) sets['topic'] = patch.topic.trim().slice(0, 250);
  if (patch.archived !== undefined && patch.archived !== (a.channel.archivedAt !== null)) {
    if (patch.archived && a.channel.isDefault) throw badRequest(sm('defaultChannelCannotArchived'));
    sets['archivedAt'] = patch.archived ? d.self.now().toISOString() : null;
    sets['archiveReason'] = patch.archived ? 'manual' : null;
    if (!patch.archived && (sets['ttlDays'] ?? a.channel.ttlDays) != null) sets['lastActivityAt'] = d.self.now().toISOString();
    archiveChange = patch.archived ? 'archived' : 'restored';
  }
  if (patch.projectId !== undefined) {
    if (patch.projectId) {
      const p = await d.ctx.identity.getProject(patch.projectId);
      if (!p || p.orgId !== a.channel.orgId) throw badRequest(sm('unknownProject'));
      if (p.archivedAt) throw projectArchived();
    }
    sets['projectId'] = patch.projectId;
  }
  if (Object.keys(sets).length) {
    try {
      await d.ctx.db`UPDATE chat_channels SET ${d.ctx.db(sets as Record<string, string>)} WHERE id = ${channelId}`;
    } catch (err) {
      if (isUniqueViolation(err)) throw badRequest(sm('channelAlreadyExists', { name: String(sets['name']) }));
      throw err;
    }
    const row = (await d.self.getChannelRow(channelId))!;
    await d.ctx.audit({
      orgId: row.orgId,
      actor: { kind: 'user', id: userId },
      action: 'chat.channel.update',
      target: `channel:${row.id}`,
      data: { fields: Object.keys(sets) },
    });
    await d.ctx.bus.emit('chat.channel.updated', { channel: toChannel(row) }, { audience: d.self.channelEventAudience(row) });
    if (archiveChange) {
      const who = (await d.self.nameResolver(row.orgId, [{ kind: 'user', id: userId }]))({ kind: 'user', id: userId });
      await postNotice(d, row, archiveChange === 'archived' ? sm('notice.channelArchived', { name: who }) : sm('notice.channelRestored', { name: who }), {
        kind: archiveChange === 'archived' ? 'channel_archived' : 'channel_restored',
        reason: 'manual',
        by: userId,
      });
    }
  }
  return (await summaryFor(d, userId, channelId))!;
}

async function extendChannel(d: ChatDeps, userId: Id, channelId: Id, ttlDays?: number): Promise<ChannelSummary> {
  const a = await d.self.requireRead(userId, channelId);
  if (a.channel.archivedAt) throw badRequest(sm('channelArchivedChannelOwnerAdminRestore'));
  if (a.channel.ttlDays == null) throw badRequest(sm('notTemporaryChannel'));
  if (!a.canWrite || (!a.member && !a.canManage)) throw forbidden(sm('joinChannelExtend'));
  if (ttlDays !== undefined && ttlDays !== a.channel.ttlDays) {
    if (!a.canManage) throw forbidden(sm('channelOwnerAdminChangeInactivityTime'));
    checkTtl(ttlDays);
  }
  const days = ttlDays ?? a.channel.ttlDays;
  await d.ctx.db`UPDATE chat_channels SET last_activity_at = ${d.self.now().toISOString()}, ttl_days = ${days} WHERE id = ${channelId}`;
  const row = (await d.self.getChannelRow(channelId))!;
  await d.ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: userId }, action: 'chat.channel.extend', target: `channel:${row.id}`, data: { ttlDays: days } });
  await d.ctx.bus.emit('chat.channel.updated', { channel: toChannel(row) }, { audience: d.self.channelEventAudience(row) });
  return (await summaryFor(d, userId, channelId))!;
}

async function sweepExpiredChannels(d: ChatDeps, limit = 100): Promise<Channel[]> {
  const now = d.self.now().toISOString();
  const candidates = await d.ctx.db.unsafe<{ id: Id }[]>(`SELECT c.id FROM chat_channels c WHERE ${EXPIRED_SQL('$1::timestamptz')} ORDER BY c.created_at LIMIT $2`, [now, limit] as never[]);
  const archived: Channel[] = [];
  for (const { id } of candidates) {
    const [row] = await d.ctx.db.unsafe<ChannelRow[]>(
      `UPDATE chat_channels c SET archived_at = $2::timestamptz, archive_reason = 'ttl'
         WHERE c.id = $1 AND ${EXPIRED_SQL('$2::timestamptz')}
         RETURNING ${CHANNEL_COLS}`,
      [id, now] as never[],
    );
    if (!row) continue;
    const channel = toChannel(row);
    archived.push(channel);
    try {
      await d.ctx.audit({ orgId: row.orgId, actor: { kind: 'system' }, action: 'chat.channel.expire', target: `channel:${row.id}`, data: { ttlDays: row.ttlDays ?? null } });
      await d.ctx.bus.emit('chat.channel.updated', { channel }, { audience: d.self.channelEventAudience(row) });
      await d.ctx.bus.emit('chat.channel.expired', { channelId: row.id, orgId: row.orgId }, { audience: d.self.channelEventAudience(row) });
      await postNotice(d, row, sm('notice.channelArchivedTtl', { count: row.ttlDays ?? 0 }), { kind: 'channel_archived', reason: 'ttl', ttlDays: row.ttlDays ?? null });
    } catch (err) {
      d.ctx.log.warn({ err, channelId: row.id }, 'post-archive notice failed');
    }
  }
  return archived;
}

async function postNotice(d: ChatDeps, channel: ChannelRow, notice: ServerMessage, metadata: JsonObject): Promise<ChatMessage> {
  const body = renderServerMessage('en', notice);
  const [row] = await d.ctx.db<{ id: Id }[]>`
      INSERT INTO chat_messages (org_id, channel_id, author_kind, body, metadata)
      VALUES (${channel.orgId}, ${channel.id}, 'system', ${body}, ${d.ctx.db.json({ ...metadata, notice: true, i18n: systemI18n(notice) } as never)})
      RETURNING id`;
  const message = (await d.self.getMessage(row!.id))!;
  await d.ctx.bus.emit('chat.message.created', { message }, { audience: d.self.audience(channel) });
  return message;
}

async function listMyChannels(d: ChatDeps, userId: Id, orgId: Id): Promise<ChannelSummary[]> {
  const rows = await d.ctx.db.unsafe<(ChannelRow & SummaryExtra)[]>(
    `${SUMMARY_SELECT} FROM chat_channel_members cm JOIN chat_channels c ON c.id = cm.channel_id
       WHERE cm.member_kind = 'user' AND cm.member_id = $1 AND c.org_id = $2 AND c.archived_at IS NULL
       ORDER BY c.kind, lower(c.name)`,
    [userId, orgId],
  );
  return withLastMessages(d, await withDmMembers(d, rows.map(toSummary)));
}

async function withLastMessages(d: ChatDeps, list: ChannelSummary[]): Promise<ChannelSummary[]> {
  if (!list.length) return list;
  const rows = await d.ctx.db<{ channelId: Id; id: Id; authorKind: 'user' | 'agent'; authorId: Id; body: string; attachments: number; createdAt: Date }[]>`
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

async function browseChannels(d: ChatDeps, userId: Id, orgId: Id, opts: { query?: string; includeArchived?: boolean } = {}): Promise<ChannelSummary[]> {
  const q = opts.query?.trim() ?? '';
  const rows = await d.ctx.db.unsafe<(ChannelRow & SummaryExtra)[]>(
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

export async function summaryFor(d: ChatDeps, userId: Id, channelId: Id): Promise<ChannelSummary | null> {
  const rows = await d.ctx.db.unsafe<(ChannelRow & SummaryExtra)[]>(
    `${SUMMARY_SELECT} FROM chat_channels c
       LEFT JOIN chat_channel_members cm ON cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $1
       WHERE c.id = $2`,
    [userId, channelId],
  );
  const [s] = await withDmMembers(d, rows.map(toSummary));
  return s ?? null;
}

async function withDmMembers(d: ChatDeps, list: ChannelSummary[]): Promise<ChannelSummary[]> {
  const dmIds = list.filter((c) => c.kind === 'dm' || c.kind === 'group_dm').map((c) => c.id);
  if (!dmIds.length) return list;
  const rows = await d.ctx.db<{ channelId: Id; memberKind: MemberKind; memberId: Id }[]>`
      SELECT channel_id, member_kind, member_id FROM chat_channel_members WHERE channel_id = ANY(${dmIds}::uuid[]) ORDER BY joined_at`;
  const by = new Map<Id, Mention[]>();
  for (const r of rows) {
    const arr = by.get(r.channelId) ?? [];
    arr.push({ kind: r.memberKind, id: r.memberId });
    by.set(r.channelId, arr);
  }
  return list.map((c) => (by.has(c.id) ? { ...c, members: by.get(c.id)! } : c));
}

export async function unreadFor(d: ChatDeps, userId: Id, channelId: Id): Promise<{ unread: number; mentions: number }> {
  const s = await summaryFor(d, userId, channelId);
  return { unread: s?.unread ?? 0, mentions: s?.mentions ?? 0 };
}

async function ensureDirectChannel(d: ChatDeps, input: { orgId: Id; members: Mention[]; createdBy?: Id }): Promise<{ channelId: Id }> {
  const members = dedupeMentions(input.members);
  if (members.length < 2) throw badRequest(sm('conversationNeedsLeastTwoParticipants'));
  if (members.length > 9) throw badRequest(sm('groupConversationMost9Participants'));
  if (!members.some((m) => m.kind === 'user')) throw badRequest(sm('conversationNeedsLeastOnePerson'));
  const key = dmKey(members);
  const [found] = await d.ctx.db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE org_id = ${input.orgId} AND dm_key = ${key}`;
  if (found) return { channelId: found.id };
  const kind: ChannelKind = members.length === 2 ? 'dm' : 'group_dm';
  const creator = input.createdBy ?? members.find((m) => m.kind === 'user')!.id;
  let created: ChannelRow | null = null;
  try {
    created = await d.ctx.db.begin(async (tx) => {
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
    const [again] = await d.ctx.db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE org_id = ${input.orgId} AND dm_key = ${key}`;
    if (again) return { channelId: again.id };
    throw err;
  }
  await d.ctx.bus.emit('chat.channel.created', { channel: toChannel(created) }, { audience: d.self.audience(created) });
  return { channelId: created.id };
}

export function createChannels(d: ChatDeps) {
  return bindDeps(d, {
    listChannels,
    ensureDefaults,
    createChannel,
    updateChannel,
    extendChannel,
    sweepExpiredChannels,
    postNotice,
    listMyChannels,
    browseChannels,
    summaryFor,
    unreadFor,
    ensureDirectChannel,
  });
}

export type ChatChannels = ReturnType<typeof createChannels>;
