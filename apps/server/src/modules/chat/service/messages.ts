import {
  roleAtLeast,
  type Id,
  type JsonObject,
  type MemberKind,
  type Mention,
  type ChatPreviewMessage,
  type Message,
  type PostMessageInput,
  type Reaction,
  type Transcript,
  isUuid,
} from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../../sdk.ts';
import { isDirectKind } from '../conversations.ts';
import { findPlainHandles, parseMentions, resolvePlainMentions } from '../mentions.ts';
import { autoMentionUserIds, markAutoMentions, realUserMentions, type ChatNotificationPrefs } from '../notifications.ts';
import { agentQuestionsFor as questionsFor, type ChatQuestion } from '../questions.ts';
import { renderTranscript } from '../transcript.ts';
import type { ChatAccess } from './access.ts';
import { MAX_BODY, MESSAGE_COLS, bindDeps, memberUserIds, toMessage, type ChatCore, type ChatMessage, type MessageRow } from './core.ts';
import type { ChatMembers } from './members.ts';
import type { ChatNotify } from './notify.ts';

interface MessageDeps {
  ctx: ModuleContext;
  self: ChatCore & ChatAccess & ChatMembers & ChatNotify;
}

async function listMessages(
  d: MessageDeps,
  channelId: Id,
  opts: { before?: string; after?: string; limit?: number; conversationId?: Id | null } = {},
): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const conversationId = opts.conversationId ?? null;
  if (opts.after) {
    const rows = await d.ctx.db.unsafe<MessageRow[]>(
      `SELECT ${MESSAGE_COLS} FROM chat_messages m
         WHERE m.channel_id = $1 AND (m.thread_id IS NULL OR (m.also_sent_to_channel AND m.deleted_at IS NULL)) AND (m.deleted_at IS NULL OR m.reply_count > 0) AND m.created_at > $2
           AND m.conversation_id IS NOT DISTINCT FROM $4::uuid
         ORDER BY m.created_at ASC LIMIT $3`,
      [channelId, opts.after, limit + 1, conversationId],
    );
    return { messages: rows.slice(0, limit).map(toMessage), hasMore: rows.length > limit };
  }
  const rows = await d.ctx.db.unsafe<MessageRow[]>(
    `SELECT ${MESSAGE_COLS} FROM chat_messages m
       WHERE m.channel_id = $1 AND (m.thread_id IS NULL OR (m.also_sent_to_channel AND m.deleted_at IS NULL)) AND (m.deleted_at IS NULL OR m.reply_count > 0)
         AND ($2::timestamptz IS NULL OR m.created_at < $2::timestamptz)
         AND m.conversation_id IS NOT DISTINCT FROM $4::uuid
       ORDER BY m.created_at DESC LIMIT $3`,
    [channelId, opts.before ?? null, limit + 1, conversationId],
  );
  return { messages: rows.slice(0, limit).map(toMessage).reverse(), hasMore: rows.length > limit };
}

async function threadRootOf(d: MessageDeps, messageId: Id): Promise<ChatMessage | null> {
  const message = await d.self.getMessage(messageId);
  return message?.threadId ? d.self.getMessage(message.threadId) : message;
}

async function getThread(d: MessageDeps, rootId: Id): Promise<{ root: ChatMessage; replies: ChatMessage[] } | null> {
  const root = await threadRootOf(d, rootId);
  if (!root) return null;
  const rows = await d.ctx.db.unsafe<MessageRow[]>(`SELECT ${MESSAGE_COLS} FROM chat_messages m WHERE m.thread_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at`, [root.id]);
  return { root, replies: rows.map(toMessage) };
}

async function resolveHandles(d: MessageDeps, orgId: Id, body: string): Promise<string> {
  const handles = findPlainHandles(body);
  if (!handles.length) return body;
  const dir = new Map<string, { kind: MemberKind; id: Id; name: string }>();
  for (const u of await d.self.listUsers(orgId)) {
    const local = u.email.split('@')[0]?.toLowerCase();
    if (local && handles.includes(local)) dir.set(local, { kind: 'user', id: u.id, name: u.name });
  }
  for (const a of await d.self.listAgents(orgId)) {
    if (handles.includes(a.slug.toLowerCase())) dir.set(a.slug.toLowerCase(), { kind: 'agent', id: a.id, name: a.name });
  }
  return resolvePlainMentions(body, dir);
}

async function filterMentions(d: MessageDeps, orgId: Id, mentions: Mention[]): Promise<Mention[]> {
  if (!mentions.length) return mentions;
  const users = new Set(await d.ctx.identity.orgMemberIds(orgId));
  const out: Mention[] = [];
  let agentIds: Set<Id> | null = null;
  for (const m of mentions) {
    if (m.kind === 'user') {
      if (users.has(m.id)) out.push(m);
    } else {
      agentIds ??= new Set((await d.self.listAgents(orgId)).map((a) => a.id));
      if (agentIds.has(m.id) || (await d.self.agentInOrg(m.id, orgId))) out.push(m);
    }
  }
  return out;
}

async function postMessage(d: MessageDeps, input: PostMessageInput): Promise<Message> {
  return createMessage(d, input);
}

async function createMessage(d: MessageDeps, input: PostMessageInput & { alsoSendToChannel?: boolean; deferAgentMembership?: boolean }): Promise<ChatMessage> {
  const channel = await d.self.getChannelRow(input.channelId);
  if (!channel) throw notFound(sm('channelNotFound'));
  if (channel.archivedAt) throw badRequest(sm('channelArchived'));
  const rawBody = input.body ?? '';
  const isPlaceholder = input.metadata?.['streaming'] === true;
  const attachmentIds = input.attachmentIds ?? [];
  if (!rawBody.trim() && !isPlaceholder && attachmentIds.length === 0) throw badRequest(sm('messageCannotEmpty'));
  if (rawBody.length > MAX_BODY) throw badRequest(sm('messageTooLongMaxCharacters', { MAX_BODY }));

  const author = input.author;
  if (input.orgId && channel.orgId !== input.orgId) throw notFound(sm('channelNotFound'));
  if (input.onBehalfOf && author.kind !== 'user' && !(await d.self.canWrite(input.onBehalfOf, channel.id))) {
    throw forbidden(sm('personSenderActsCannotWriteChannel'));
  }
  if (author.kind === 'user') {
    const member = await d.self.getMember(channel.id, 'user', author.id);
    if (!member) {
      if (channel.kind !== 'public' || !(await d.ctx.auth.getOrgRole(author.id, channel.orgId))) throw forbidden(sm('notMemberChannel'));
      await d.self.addMembers(channel.id, [{ kind: 'user', id: author.id }], author, { validated: true });
    }
  } else if (author.kind === 'agent' && !input.deferAgentMembership) {
    const member = await d.self.getMember(channel.id, 'agent', author.id);
    if (!member) {
      const agent = await d.ctx.services
        .optional('chatAgents')
        ?.getAgent(author.id)
        .catch(() => null);
      if (!agent || agent.orgId !== channel.orgId) throw forbidden(sm('agentDoesNotBelongOrganizationChannel'));
      if (channel.kind === 'dm' || channel.kind === 'group_dm') throw forbidden(sm('agentNotParticipantConversation'));
      if (channel.kind === 'private' && !input.onBehalfOf) throw forbidden(sm('agentNotMemberPrivateChannel'));
      await d.self.addMembers(channel.id, [{ kind: 'agent', id: author.id }], { kind: 'system' }, { validated: true });
    }
  }

  let threadId: Id | null = null;
  let threadRoot: ChatMessage | null = null;
  if (input.threadId) {
    const parent = await d.self.getMessage(input.threadId);
    if (!parent || parent.channelId !== channel.id) throw badRequest(sm('unknownThread'));
    threadId = parent.threadId ?? parent.id;
    threadRoot = parent.threadId ? await d.self.getMessage(threadId) : parent;
  }
  const alsoSent = threadId !== null && input.alsoSendToChannel === true;

  let conversationId: Id | null = threadRoot ? (threadRoot.conversationId ?? null) : (input.conversationId ?? null);
  if (conversationId && !threadRoot) {
    const conversation = await d.self.conversations.get(conversationId);
    if (!conversation || conversation.channelId !== channel.id) throw badRequest(sm('unknownConversation'));
    if (conversation.archivedAt && author.kind === 'user') throw badRequest(sm('conversationArchivedReopenWrite'));
    if (conversation.import && !conversation.import.continuedAt && author.kind === 'user') {
      throw badRequest(sm('claudeCodeConversationReadOnlyClick'));
    }
  }
  if (!isDirectKind(channel.kind)) conversationId = null;

  const body = isPlaceholder ? rawBody : await resolveHandles(d, channel.orgId, rawBody);
  const mentions = markAutoMentions(await filterMentions(d, channel.orgId, parseMentions(body)), autoMentionUserIds(input));

  const { message, follows, tab } = await d.ctx.db.begin(async (tx) => {
    const [row] = await tx<{ id: Id }[]>`
        INSERT INTO chat_messages (org_id, channel_id, thread_id, author_kind, author_id, body, mentions, metadata, also_sent_to_channel, conversation_id)
        VALUES (${channel.orgId}, ${channel.id}, ${threadId}, ${author.kind}, ${author.id ?? null}, ${body},
                ${tx.json(mentions as never)}, ${tx.json((input.metadata ?? {}) as never)}, ${alsoSent}, ${conversationId})
        RETURNING id`;
    if (attachmentIds.length) {
      const uploaderId = author.kind === 'user' ? author.id : (input.onBehalfOf ?? null);
      const files = await d.self.attachments.claim(tx, { ids: attachmentIds, orgId: channel.orgId, channelId: channel.id, messageId: row!.id, uploaderId });
      await tx`UPDATE chat_messages SET attachments = ${tx.json(files as never)} WHERE id = ${row!.id}`;
    }
    if (threadId) {
      await tx`
          UPDATE chat_messages SET
            reply_count = (SELECT count(*)::int FROM chat_messages r WHERE r.thread_id = ${threadId} AND r.deleted_at IS NULL),
            last_reply_at = clock_timestamp()
          WHERE id = ${threadId}`;
    }
    if (author.kind !== 'system' && !isPlaceholder && channel.ttlDays != null) await tx`UPDATE chat_channels SET last_activity_at = now() WHERE id = ${channel.id} AND ttl_days IS NOT NULL`;
    const msg = (await d.self.getMessage(row!.id, tx))!;
    const tab = conversationId
      ? await d.self.conversations.onMessage(tx, {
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
    let follows: Awaited<ReturnType<ChatNotificationPrefs['autoFollow']>> = [];
    if (threadId && !isPlaceholder) {
      const ids = new Set<Id>(realUserMentions(mentions));
      if (author.kind === 'user') ids.add(author.id);
      if (threadRoot?.author.kind === 'user') ids.add(threadRoot.author.id);
      if (channel.kind !== 'public') {
        const members = new Set(await memberUserIds(tx, channel.id));
        for (const id of ids) if (!members.has(id)) ids.delete(id);
      }
      follows = await d.self.prefs.autoFollow(channel.id, threadId, ids, tx);
    }
    return { message: msg, follows, tab };
  });

  await d.ctx.bus.emit('chat.message.created', { message }, { audience: d.self.audience(channel) });
  if (threadId) {
    const root = await d.self.getMessage(threadId);
    if (root) await d.ctx.bus.emit('chat.message.updated', { message: root }, { audience: d.self.audience(channel) });
  }
  if (tab?.changed) await d.ctx.bus.emit('chat.conversation.updated', { conversation: tab.changed }, { audience: d.self.audience(channel) });
  else if (tab?.reopenedFor.length && conversationId) {
    const conversation = await d.self.conversations.get(conversationId);
    if (conversation) await d.ctx.bus.emit('chat.conversation.updated', { conversation }, { audience: { users: tab.reopenedFor, org: channel.orgId } });
  }
  if (follows.length) await d.self.prefs.emitSubscriptions(channel.orgId, follows);
  if (!isPlaceholder) await d.self.notify(channel, message, mentions);
  return message;
}

async function mergeMessageMetadata(d: MessageDeps, messageId: Id, metadata: JsonObject): Promise<void> {
  await d.ctx.db`UPDATE chat_messages SET metadata = metadata || ${d.ctx.db.json(metadata as never)} WHERE id = ${messageId} AND deleted_at IS NULL`;
}

async function agentQuestionsFor(d: MessageDeps, input: { orgId: Id; personId: Id; viewerId: Id; since: Date; answeredSince: Date; limit: number }): Promise<ChatQuestion[]> {
  if (!isUuid(input.orgId) || !isUuid(input.personId) || !isUuid(input.viewerId)) return [];
  return questionsFor(d.ctx.db, input);
}

async function annotateMessage(d: MessageDeps, messageId: Id, metadata: JsonObject): Promise<void> {
  await mergeMessageMetadata(d, messageId, metadata);
  const message = await d.self.getMessage(messageId);
  if (!message || message.deletedAt) return;
  const channel = await d.self.getChannelRow(message.channelId);
  if (channel) await d.ctx.bus.emit('chat.message.updated', { message }, { audience: d.self.audience(channel) });
}

async function runPostedChoices(d: MessageDeps, runId: Id): Promise<boolean> {
  const [row] = await d.ctx.db<{ found: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM chat_messages WHERE metadata->>'agentRunId' = ${runId} AND metadata ? 'choices' AND deleted_at IS NULL) AS found`;
  return row?.found ?? false;
}

async function discardPlaceholder(d: MessageDeps, messageId: Id): Promise<void> {
  const existing = await d.self.getMessage(messageId);
  if (!existing || existing.deletedAt) return;
  const channel = (await d.self.getChannelRow(existing.channelId))!;
  await d.ctx.db.begin(async (tx) => {
    await tx`DELETE FROM chat_messages WHERE id = ${messageId}`;
    if (existing.threadId)
      await tx`UPDATE chat_messages SET reply_count = (SELECT count(*)::int FROM chat_messages r WHERE r.thread_id = ${existing.threadId} AND r.deleted_at IS NULL)
          WHERE id = ${existing.threadId}`;
  });
  await d.ctx.bus.emit('chat.message.deleted', { channelId: existing.channelId, messageId, threadId: existing.threadId }, { audience: d.self.audience(channel) });
  if (existing.threadId) {
    const root = await d.self.getMessage(existing.threadId);
    if (root) await d.ctx.bus.emit('chat.message.updated', { message: root }, { audience: d.self.audience(channel) });
  }
}

async function finalizeMessage(d: MessageDeps, messageId: Id, body: string, metadata: JsonObject): Promise<ChatMessage | null> {
  const existing = await d.self.getMessage(messageId);
  if (!existing) return null;
  const channel = (await d.self.getChannelRow(existing.channelId))!;
  const resolved = await resolveHandles(d, channel.orgId, body.slice(0, MAX_BODY));
  const mentions = await filterMentions(d, channel.orgId, parseMentions(resolved));
  await d.ctx.db`
      UPDATE chat_messages SET body = ${resolved}, mentions = ${d.ctx.db.json(mentions as never)},
        metadata = metadata || ${d.ctx.db.json(metadata as never)}
      WHERE id = ${messageId} AND deleted_at IS NULL`;
  if (channel.ttlDays != null) await d.ctx.db`UPDATE chat_channels SET last_activity_at = now() WHERE id = ${channel.id} AND ttl_days IS NOT NULL AND archived_at IS NULL`;
  const message = (await d.self.getMessage(messageId))!;
  await d.ctx.bus.emit('chat.message.updated', { message }, { audience: d.self.audience(channel) });
  await d.self.notify(channel, message, mentions);
  return message;
}

async function editMessage(d: MessageDeps, userId: Id, messageId: Id, body: string): Promise<ChatMessage> {
  const existing = await d.self.getMessage(messageId);
  if (!existing || existing.deletedAt) throw notFound(sm('messageNotFound'));
  const a = await d.self.requireRead(userId, existing.channelId);
  if (existing.author.kind !== 'user' || existing.author.id !== userId) throw forbidden(sm('editOnlyOwnMessages'));
  if (a.channel.archivedAt) throw badRequest(sm('channelArchived'));
  if (!body.trim() && existing.attachments.length === 0) throw badRequest(sm('messageCannotEmpty'));
  if (body.length > MAX_BODY) throw badRequest(sm('messageTooLongMaxCharacters', { MAX_BODY }));
  const resolved = await resolveHandles(d, a.channel.orgId, body);
  const mentions = await filterMentions(d, a.channel.orgId, parseMentions(resolved));
  await d.ctx.db`
      UPDATE chat_messages SET body = ${resolved}, mentions = ${d.ctx.db.json(mentions as never)}, edited_at = now()
      WHERE id = ${messageId}`;
  const message = (await d.self.getMessage(messageId))!;
  await d.ctx.bus.emit('chat.message.updated', { message }, { audience: d.self.audience(a.channel) });
  const before = new Set(existing.mentions.map((m) => `${m.kind}:${m.id}`));
  const added = mentions.filter((m) => !before.has(`${m.kind}:${m.id}`));
  if (added.length) await d.self.notify(a.channel, message, added, { onlyMentions: true });
  return message;
}

async function deleteMessage(d: MessageDeps, userId: Id, messageId: Id): Promise<void> {
  const existing = await d.self.getMessage(messageId);
  if (!existing || existing.deletedAt) throw notFound(sm('messageNotFound'));
  const a = await d.self.requireRead(userId, existing.channelId);
  const own = existing.author.kind === 'user' && existing.author.id === userId;
  const moderator = roleAtLeast(a.orgRole!, 'admin') || (existing.author.kind !== 'user' && (a.canManage || a.member !== null));
  if (!own && !moderator) throw forbidden(sm('cannotDeleteMessage'));
  const revoked = await d.ctx.db.begin(async (tx) => {
    await tx`UPDATE chat_messages SET deleted_at = now(), body = '', mentions = '[]'::jsonb, attachments = '[]'::jsonb WHERE id = ${messageId}`;
    const shas = await d.self.attachments.revokeForMessage(messageId, tx);
    await tx`DELETE FROM chat_reactions WHERE message_id = ${messageId}`;
    if (existing.threadId)
      await tx`UPDATE chat_messages SET reply_count = (SELECT count(*)::int FROM chat_messages r WHERE r.thread_id = ${existing.threadId} AND r.deleted_at IS NULL)
                 WHERE id = ${existing.threadId}`;
    return shas;
  });
  await d.self.attachments.removeBlobsIfUnreferenced(revoked);
  await d.self.reminders.cancelForMessage(messageId);
  await d.ctx.audit({ orgId: a.channel.orgId, actor: { kind: 'user', id: userId }, action: 'chat.message.delete', target: `message:${messageId}`, data: { own, attachments: revoked.length } });
  await d.ctx.bus.emit('chat.message.deleted', { channelId: existing.channelId, messageId, threadId: existing.threadId }, { audience: d.self.audience(a.channel) });
  if (existing.threadId) {
    const root = await d.self.getMessage(existing.threadId);
    if (root) await d.ctx.bus.emit('chat.message.updated', { message: root }, { audience: d.self.audience(a.channel) });
  }
}

async function toggleReaction(d: MessageDeps, userId: Id, messageId: Id, emoji: string): Promise<Reaction[]> {
  const msg = await d.self.getMessage(messageId);
  if (!msg || msg.deletedAt) throw notFound(sm('messageNotFound'));
  const a = await d.self.requireRead(userId, msg.channelId);
  if (!a.canWrite) throw forbidden(sm('cannotReactChannel'));
  const e = emoji.trim();
  if (!e || e.length > 64 || /\s/.test(e)) throw badRequest(sm('invalidReaction'));
  const removed = await d.ctx.db`DELETE FROM chat_reactions WHERE message_id = ${messageId} AND user_id = ${userId} AND emoji = ${e}`;
  if (removed.count === 0) {
    const [stat] = await d.ctx.db<{ n: number }[]>`SELECT count(DISTINCT emoji)::int AS n FROM chat_reactions WHERE message_id = ${messageId}`;
    if ((stat?.n ?? 0) >= 30) throw badRequest(sm('tooManyDifferentReactions'));
    await d.ctx.db`INSERT INTO chat_reactions (message_id, user_id, emoji) VALUES (${messageId}, ${userId}, ${e}) ON CONFLICT DO NOTHING`;
  }
  const reactions = (await d.self.getMessage(messageId))!.reactions;
  await d.ctx.bus.emit('chat.reaction.changed', { channelId: msg.channelId, messageId, reactions }, { audience: d.self.audience(a.channel) });
  return reactions;
}

async function getThreadTranscript(d: MessageDeps, input: { messageId: Id; includeThread?: boolean }): Promise<Transcript> {
  const message = await d.self.getMessage(input.messageId);
  if (!message) throw notFound(sm('messageNotFound'));
  const channel = (await d.self.getChannelRow(message.channelId))!;
  let messages: Message[] = [message];
  let threadId: Id | null = message.threadId;
  if (input.includeThread !== false && (message.threadId || message.replyCount > 0)) {
    const thread = await getThread(d, message.threadId ?? message.id);
    if (thread) {
      messages = [thread.root, ...thread.replies];
      threadId = thread.root.id;
    }
  }
  const nameOf = await d.self.nameResolver(
    channel.orgId,
    messages.map((m) => m.author),
  );
  const channelName = channel.kind === 'public' || channel.kind === 'private' ? `#${channel.name}` : 'a direct message';
  return { channelId: channel.id, threadId, messages, markdown: renderTranscript(messages, { nameOf, channelName }) };
}

async function recentContext(d: MessageDeps, channelId: Id, threadId: Id | null, limit = 30, conversationId: Id | null = null): Promise<Message[]> {
  if (threadId) {
    const root = await threadRootOf(d, threadId);
    if (!root) return [];
    const newest = await d.ctx.db.unsafe<MessageRow[]>(`SELECT ${MESSAGE_COLS} FROM chat_messages m WHERE m.thread_id = $1 AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT $2`, [
      root.id,
      limit,
    ]);
    const replies = newest.map(toMessage).reverse();
    return replies.length < limit ? [root, ...replies] : replies;
  }
  return (await listMessages(d, channelId, { limit, conversationId })).messages.filter((m) => !m.deletedAt);
}

async function conversationPreview(d: MessageDeps, input: { channelId: Id; threadId: Id | null; limit: number }): Promise<ChatPreviewMessage[]> {
  const limit = Math.min(Math.max(input.limit, 1), 200);
  const rows = input.threadId
    ? await d.ctx.db.unsafe<MessageRow[]>(
        `SELECT ${MESSAGE_COLS} FROM chat_messages m
           WHERE m.channel_id = $1 AND (m.id = $2 OR m.thread_id = $2) AND (m.deleted_at IS NULL OR m.id = $2)
           ORDER BY m.created_at DESC LIMIT $3`,
        [input.channelId, input.threadId, limit],
      )
    : await d.ctx.db.unsafe<MessageRow[]>(
        `SELECT ${MESSAGE_COLS} FROM chat_messages m
           WHERE m.channel_id = $1 AND m.thread_id IS NULL AND m.deleted_at IS NULL
           ORDER BY m.created_at DESC LIMIT $2`,
        [input.channelId, limit],
      );
  const messages = rows.map(toMessage).reverse();
  const names = await authorNames(d, input.channelId, messages);
  return messages.map((message) => ({ message, authorName: message.author.kind === 'system' ? null : (names.get(`${message.author.kind}:${message.author.id}`) ?? null) }));
}

async function authorNames(d: MessageDeps, channelId: Id, messages: readonly ChatMessage[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const userIds = [...new Set(messages.flatMap((m) => (m.author.kind === 'user' ? [m.author.id] : [])))];
  if (userIds.length) {
    for (const u of await d.ctx.db<{ id: Id; name: string }[]>`SELECT id, name FROM users WHERE id = ANY(${userIds}::uuid[])`) names.set(`user:${u.id}`, u.name);
  }
  const agentIds = [...new Set(messages.flatMap((m) => (m.author.kind === 'agent' ? [m.author.id] : [])))];
  const agents = agentIds.length ? d.ctx.services.optional('chatAgents') : undefined;
  if (!agents) return names;
  const channel = await d.self.getChannel(channelId);
  for (const agent of await Promise.all(agentIds.map((id) => agents.getAgent(id)))) {
    if (agent && agent.orgId === channel?.orgId) names.set(`agent:${agent.id}`, agent.name);
  }
  return names;
}

export function createMessages(d: MessageDeps) {
  return bindDeps(d, {
    listMessages,
    conversationPreview,
    getThread,
    resolveHandles,
    filterMentions,
    postMessage,
    createMessage,
    mergeMessageMetadata,
    agentQuestionsFor,
    annotateMessage,
    runPostedChoices,
    discardPlaceholder,
    finalizeMessage,
    editMessage,
    deleteMessage,
    toggleReaction,
    getThreadTranscript,
    recentContext,
  });
}

export type ChatMessages = ReturnType<typeof createMessages>;
