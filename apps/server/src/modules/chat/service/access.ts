import { roleAtLeast, type Actor, type Audience, type Channel, type ChatService, type Id, type Mention, type MemberKind, type StoredAttachment } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { forbidden, notFound, sm } from '../../../sdk.ts';
import type { ChannelRow, DirectoryAgent, DirectoryUser, MemberRow } from '../types.ts';
import { CHANNEL_COLS, MESSAGE_COLS, bindDeps, isUuid, toChannel, toMessage, type Access, type ChatCore, type ChatMessage, type MessageRow } from './core.ts';

interface AccessDeps {
  ctx: ModuleContext;
  self: ChatCore;
  agentDirCache: Map<Id, { at: number; agents: DirectoryAgent[] }>;
}

function getAttachment(d: AccessDeps, attachmentId: Id): Promise<StoredAttachment | null> {
  return d.self.attachments.get(attachmentId);
}

function readAttachment(d: AccessDeps, attachmentId: Id): Promise<{ attachment: StoredAttachment; data: Uint8Array } | null> {
  return d.self.attachments.read(attachmentId);
}

function audience(d: AccessDeps, channel: Pick<Channel, 'id'> & { kind?: Channel['kind'] }): Audience {
  if (channel.kind && channel.kind !== 'public') return [{ channel: channel.id }];
  return [{ channel: channel.id }, { topic: `channel:${channel.id}` }];
}

function channelEventAudience(d: AccessDeps, channel: Pick<Channel, 'id' | 'kind' | 'orgId'>): Audience {
  return channel.kind === 'public' ? [{ org: channel.orgId }, { topic: `channel:${channel.id}` }] : audience(d, channel);
}

async function getChannelRow(d: AccessDeps, channelId: Id, db: Queryable = d.ctx.db): Promise<ChannelRow | null> {
  if (!isUuid(channelId)) return null;
  const [row] = await db.unsafe<ChannelRow[]>(`SELECT ${CHANNEL_COLS} FROM chat_channels c WHERE c.id = $1`, [channelId]);
  return row ?? null;
}

async function getChannel(d: AccessDeps, channelId: Id): Promise<Channel | null> {
  const row = await getChannelRow(d, channelId);
  return row ? toChannel(row) : null;
}

async function getMessage(d: AccessDeps, messageId: Id, db: Queryable = d.ctx.db): Promise<ChatMessage | null> {
  if (!isUuid(messageId)) return null;
  const [row] = await db.unsafe<MessageRow[]>(`SELECT ${MESSAGE_COLS} FROM chat_messages m WHERE m.id = $1`, [messageId]);
  return row ? toMessage(row) : null;
}

async function getMember(d: AccessDeps, channelId: Id, kind: MemberKind, id: Id, db: Queryable = d.ctx.db): Promise<MemberRow | null> {
  const [row] = await db<MemberRow[]>`
      SELECT channel_id, member_kind, member_id, role, last_read_at, joined_at FROM chat_channel_members
      WHERE channel_id = ${channelId} AND member_kind = ${kind} AND member_id = ${id}`;
  return row ?? null;
}

async function getChannelUserIds(d: AccessDeps, channelId: Id): Promise<Id[]> {
  if (!isUuid(channelId)) return [];
  const rows = await d.ctx.db<{ memberId: Id }[]>`
      SELECT member_id FROM chat_channel_members WHERE channel_id = ${channelId} AND member_kind = 'user'`;
  return rows.map((r) => r.memberId);
}

async function getCurrentChannelUserIds(d: AccessDeps, channelId: Id): Promise<Id[]> {
  if (!isUuid(channelId)) return [];
  const rows = await d.ctx.db<{ memberId: Id }[]>`
      SELECT cm.member_id FROM chat_channel_members cm
      JOIN chat_channels c ON c.id = cm.channel_id
      JOIN org_members om ON om.org_id = c.org_id AND om.user_id = cm.member_id
      WHERE cm.channel_id = ${channelId} AND cm.member_kind = 'user'`;
  return rows.map((r) => r.memberId);
}

async function access(d: AccessDeps, userId: Id, channelId: Id): Promise<Access> {
  const channel = await getChannelRow(d, channelId);
  if (!channel) throw notFound(sm('channelNotFound'));
  const [orgRole, member] = await Promise.all([d.ctx.auth.getOrgRole(userId, channel.orgId), getMember(d, channel.id, 'user', userId)]);
  const inOrg = orgRole !== null;
  const canRead = inOrg && (channel.kind === 'public' || member !== null);
  const archived = channel.archivedAt !== null;
  const canWrite = canRead && !archived && (member !== null || channel.kind === 'public');
  const canManage = canRead && (channel.kind === 'public' || channel.kind === 'private') && (member?.role === 'owner' || roleAtLeast(orgRole!, 'admin'));
  return { channel, member, orgRole, canRead, canWrite, canManage };
}

async function requireRead(d: AccessDeps, userId: Id, channelId: Id): Promise<Access> {
  const a = await access(d, userId, channelId);
  if (!a.canRead) throw a.orgRole ? notFound(sm('channelNotFound')) : forbidden(sm('noAccessChannel'));
  return a;
}

async function canRead(d: AccessDeps, userId: Id, channelId: Id): Promise<boolean> {
  try {
    return (await access(d, userId, channelId)).canRead;
  } catch {
    return false;
  }
}

async function canWrite(d: AccessDeps, userId: Id, channelId: Id): Promise<boolean> {
  try {
    return (await access(d, userId, channelId)).canWrite;
  } catch {
    return false;
  }
}

async function canManage(d: AccessDeps, userId: Id, channelId: Id): Promise<boolean> {
  try {
    return (await access(d, userId, channelId)).canManage;
  } catch {
    return false;
  }
}

async function listUsers(d: AccessDeps, orgId: Id): Promise<DirectoryUser[]> {
  const members = await d.ctx.identity.listMembers(orgId);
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

async function listAgents(d: AccessDeps, orgId: Id, { fresh = false }: { fresh?: boolean } = {}): Promise<DirectoryAgent[]> {
  const cached = d.agentDirCache.get(orgId);
  if (!fresh && cached && Date.now() - cached.at < 15_000) return cached.agents;
  const agents = d.ctx.services.optional('chatAgents');
  if (!agents) return [];
  try {
    const list = await agents.listAgents(orgId);
    const out = list.map((a) => ({ id: a.id, slug: a.slug, name: a.name, avatar: a.avatar, role: a.role, status: a.status, skills: a.skills ?? [], statusLine: a.statusLine ?? null }));
    d.agentDirCache.set(orgId, { at: Date.now(), agents: out });
    return out;
  } catch (err) {
    d.ctx.log.warn({ err }, 'agents.listAgents failed');
    return cached?.agents ?? [];
  }
}

async function agentInOrg(d: AccessDeps, agentId: Id, orgId: Id): Promise<boolean> {
  const agents = d.ctx.services.optional('chatAgents');
  if (!agents) return false;
  try {
    const a = await agents.getAgent(agentId);
    return a !== null && a.orgId === orgId;
  } catch {
    return false;
  }
}

async function nameResolver(d: AccessDeps, orgId: Id, actors: (Actor | Mention)[]): Promise<(a: Actor | Mention) => string> {
  const userIds = [...new Set(actors.filter((a) => a.kind === 'user').map((a) => a.id!))];
  const users = new Map<Id, string>();
  if (userIds.length) {
    const rows = await d.ctx.db<{ id: Id; name: string }[]>`SELECT id, name FROM users WHERE id = ANY(${userIds}::uuid[])`;
    for (const r of rows) users.set(r.id, r.name);
  }
  const agents = new Map<Id, string>();
  if (actors.some((a) => a.kind === 'agent')) for (const a of await listAgents(d, orgId)) agents.set(a.id, a.name);
  return (a) => {
    if (a.kind === 'system') return 'Hive5';
    if (a.kind === 'user') return users.get(a.id!) ?? 'User';
    return agents.get(a.id!) ?? 'Agent';
  };
}

function importClaudeConversation(d: AccessDeps, input: Parameters<ChatService['importClaudeConversation']>[0]): Promise<{ channelId: Id; conversationId: Id; imported: number }> {
  return d.self.conversations.importClaude(input);
}

export function createAccess(ctx: ModuleContext, self: ChatCore) {
  const deps: AccessDeps = { ctx, self, agentDirCache: new Map() };
  return bindDeps(deps, {
    getAttachment,
    readAttachment,
    audience,
    channelEventAudience,
    getChannelRow,
    getChannel,
    getMessage,
    getMember,
    getChannelUserIds,
    getCurrentChannelUserIds,
    access,
    requireRead,
    canRead,
    canWrite,
    canManage,
    listUsers,
    listAgents,
    agentInOrg,
    nameResolver,
    importClaudeConversation,
  });
}

export type ChatAccess = ReturnType<typeof createAccess>;

export interface ChatDeps {
  ctx: ModuleContext;
  self: ChatCore & ChatAccess;
}
