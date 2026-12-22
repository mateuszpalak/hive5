import { type Actor, type Audience, type Id, type Mention } from '@hive/contracts';
import { badRequest, forbidden, notFound, sm } from '../../../sdk.ts';
import { isDirectKind } from '../conversations.ts';
import type { ChannelMemberInfo, ChannelMemberRole, ChannelSummary, MemberRow } from '../types.ts';
import type { ChatDeps } from './access.ts';
import { summaryFor, unreadFor } from './channels.ts';
import { bindDeps, isUuid } from './core.ts';

export async function validateMembers(d: ChatDeps, orgId: Id, members: Mention[]): Promise<Mention[]> {
  const out: Mention[] = [];
  const seen = new Set<string>();
  const userIds = members.filter((m) => m.kind === 'user').map((m) => m.id);
  const orgUsers = new Set(userIds.length ? await d.ctx.identity.orgMemberIds(orgId) : []);
  for (const m of members) {
    const key = `${m.kind}:${m.id}`;
    if (seen.has(key) || !isUuid(m.id)) continue;
    seen.add(key);
    if (m.kind === 'user') {
      if (!orgUsers.has(m.id)) throw badRequest(sm('userNotMemberOrganization'));
      out.push(m);
    } else {
      if (!(await d.self.agentInOrg(m.id, orgId))) throw badRequest(sm('unknownAgent'));
      out.push(m);
    }
  }
  return out;
}

async function addMembers(d: ChatDeps, channelId: Id, members: Mention[], actor: Actor, opts: { validated?: boolean } = {}): Promise<void> {
  const channel = await d.self.getChannelRow(channelId);
  if (!channel) throw notFound(sm('channelNotFound'));
  if (isDirectKind(channel.kind)) throw badRequest(sm('participantsCannotAddedDirectConversationCreate'));
  const valid = opts.validated ? members : await validateMembers(d, channel.orgId, members);
  for (const m of valid) {
    const [row] = await d.ctx.db<MemberRow[]>`
        INSERT INTO chat_channel_members (channel_id, member_kind, member_id, last_read_at)
        VALUES (${channelId}, ${m.kind}, ${m.id}, now())
        ON CONFLICT DO NOTHING
        RETURNING channel_id, member_kind, member_id, role, last_read_at, joined_at`;
    if (!row) continue;
    if (m.kind === 'user') d.self.audienceCache.invalidate();
    await d.ctx.bus.emit(
      'chat.channel.member.added',
      { member: { channelId, memberKind: row.memberKind, memberId: row.memberId, lastReadAt: row.lastReadAt, joinedAt: row.joinedAt } },
      { audience: [...asArray(d.self.audience(channel)), ...(m.kind === 'user' ? [{ users: [m.id] }] : [])] },
    );
  }
  if (valid.length && actor.kind !== 'system')
    await d.ctx.audit({ orgId: channel.orgId, actor, action: 'chat.channel.members.add', target: `channel:${channelId}`, data: { members: valid as never } });
}

async function addMembersAs(d: ChatDeps, userId: Id, channelId: Id, members: Mention[]): Promise<void> {
  const a = await d.self.requireRead(userId, channelId);
  if (a.channel.kind === 'dm' || a.channel.kind === 'group_dm') throw badRequest(sm('peopleCannotAddedDirectConversationCreate'));
  if (a.channel.archivedAt) throw badRequest(sm('channelArchived'));
  if (!a.member && !a.canManage) throw forbidden(sm('onlyChannelMembersInvite'));
  await addMembers(d, channelId, members, { kind: 'user', id: userId });
}

async function removeMember(d: ChatDeps, userId: Id, channelId: Id, target: Mention): Promise<void> {
  const a = await d.self.requireRead(userId, channelId);
  const self = target.kind === 'user' && target.id === userId;
  if (a.channel.kind === 'dm') throw badRequest(sm('oneToOneConversationCannotBeLeft'));
  if (!self && !a.canManage) throw forbidden(sm('cannotRemoveMembersChannel'));
  if (a.channel.isDefault && target.kind === 'user') throw badRequest(sm('defaultChannelCannotLeft'));
  const res = await d.self.audienceCache.whileRemoving(
    async () => d.ctx.db`
      DELETE FROM chat_channel_members WHERE channel_id = ${channelId} AND member_kind = ${target.kind} AND member_id = ${target.id}`,
  );
  if (res.count === 0) return;
  await d.ctx.audit({
    orgId: a.channel.orgId,
    actor: { kind: 'user', id: userId },
    action: self ? 'chat.channel.leave' : 'chat.channel.members.remove',
    target: `channel:${channelId}`,
    data: { member: target as never },
  });
  await d.ctx.bus.emit(
    'chat.channel.member.removed',
    { channelId, memberKind: target.kind, memberId: target.id },
    { audience: [...asArray(d.self.audience(a.channel)), ...(target.kind === 'user' ? [{ users: [target.id] }] : [])] },
  );
  if (target.kind === 'user') await d.ctx.presence.revalidateTopics(target.id, `channel:${channelId}`);
}

async function join(d: ChatDeps, userId: Id, channelId: Id): Promise<ChannelSummary> {
  const a = await d.self.requireRead(userId, channelId);
  if (a.channel.kind !== 'public') throw forbidden(sm('invitedPrivateChannel'));
  if (a.channel.archivedAt) throw badRequest(sm('channelArchived'));
  if (!a.member) await addMembers(d, channelId, [{ kind: 'user', id: userId }], { kind: 'user', id: userId }, { validated: true });
  return (await summaryFor(d, userId, channelId))!;
}

async function listMembers(d: ChatDeps, userId: Id, channelId: Id): Promise<ChannelMemberInfo[]> {
  const a = await d.self.requireRead(userId, channelId);
  const rows = await d.ctx.db<MemberRow[]>`
      SELECT channel_id, member_kind, member_id, role, last_read_at, joined_at FROM chat_channel_members
      WHERE channel_id = ${channelId} ORDER BY member_kind DESC, joined_at`;
  const users = new Map<Id, { name: string; avatarUrl: string | null }>();
  const uids = rows.filter((r) => r.memberKind === 'user').map((r) => r.memberId);
  if (uids.length) {
    for (const u of await d.ctx.db<{ id: Id; name: string; avatarUrl: string | null }[]>`
        SELECT id, name, avatar_url FROM users WHERE id = ANY(${uids}::uuid[])`)
      users.set(u.id, u);
  }
  const agents = new Map((await d.self.listAgents(a.channel.orgId)).map((x) => [x.id, x]));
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

async function markRead(d: ChatDeps, userId: Id, channelId: Id, at?: string, conversationId?: Id | null, allTabs = false): Promise<{ unread: number; mentions: number; lastReadAt: string | null }> {
  const a = await d.self.requireRead(userId, channelId);
  if (!a.member) return { unread: 0, mentions: 0, lastReadAt: null };
  if (conversationId) {
    const conversation = await d.self.conversations.get(conversationId);
    if (!conversation || conversation.channelId !== channelId) throw badRequest(sm('unknownConversation'));
    await d.self.conversations.markRead(userId, conversationId, at ?? null);
    const counts = await unreadFor(d, userId, channelId);
    await d.ctx.bus.emit('chat.unread.changed', { channelId, ...counts }, { audience: { users: [userId] } });
    return { ...counts, lastReadAt: at ?? d.self.now().toISOString() };
  }
  if (allTabs && isDirectKind(a.channel.kind)) {
    await d.ctx.db`
        INSERT INTO chat_conversation_members (conversation_id, user_id, last_read_at)
        SELECT id, ${userId}, coalesce(${at ?? null}::timestamptz, now()) FROM chat_conversations WHERE channel_id = ${channelId}
        ON CONFLICT (conversation_id, user_id) DO UPDATE
          SET last_read_at = GREATEST(coalesce(chat_conversation_members.last_read_at, '-infinity'), EXCLUDED.last_read_at)`;
  }
  const [row] = await d.ctx.db<{ lastReadAt: string | null }[]>`
      UPDATE chat_channel_members SET last_read_at = GREATEST(coalesce(last_read_at, '-infinity'), coalesce(${at ?? null}::timestamptz, now()))
      WHERE channel_id = ${channelId} AND member_kind = 'user' AND member_id = ${userId}
      RETURNING last_read_at`;
  const counts = await unreadFor(d, userId, channelId);
  await d.ctx.bus.emit('chat.unread.changed', { channelId, ...counts }, { audience: { users: [userId] } });
  return { ...counts, lastReadAt: row?.lastReadAt ?? null };
}

function asArray(a: Audience) {
  return Array.isArray(a) ? a : [a];
}

export function createMembers(d: ChatDeps) {
  return bindDeps(d, { validateMembers, addMembers, addMembersAs, removeMember, join, listMembers, markRead });
}

export type ChatMembers = ReturnType<typeof createMembers>;
