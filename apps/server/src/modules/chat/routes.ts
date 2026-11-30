import type { ChatChannelsResponse, ChatMessagesPage } from '@hive/contracts';
import { z } from 'zod';
import {
  MAX_CHANNEL_TTL_DAYS,
  MIN_CHANNEL_TTL_DAYS,
  ROUTER_MAX_PER_HOUR_LIMIT,
  answerChoiceBodySchema,
  chatSearchParamsSchema,
  messageAttachmentsBodySchema,
  threadReplyOptionsSchema,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound } from '../../sdk.ts';
import type { ChatActions } from './actions.ts';
import type { AgentRunner } from './agent-runner.ts';
import type { ChatChoices } from './choices.ts';
import type { ChannelRouter } from './router.ts';
import { MAX_BODY, type Chat } from './service.ts';

const uuid = z.string().uuid();
const mention = z.object({ kind: z.enum(['user', 'agent']), id: uuid });
const idParam = z.object({ id: uuid });

const createChannelBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['public', 'private']).default('public'),
  topic: z.string().max(250).default(''),
  projectId: uuid.nullable().optional(),
  members: z.array(mention).max(200).default([]),
  /** v3: temporary channel (archived after `ttlDays` without activity); null/absent = permanent */
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).nullable().optional(),
});

const updateChannelBody = z.object({
  /** idea F3: agents may answer messages without an @mention (opt-in) */
  agentRouter: z
    .object({
      enabled: z.boolean().optional(),
      maxPerHour: z.number().int().min(1).max(ROUTER_MAX_PER_HOUR_LIMIT).optional(),
      topics: z.record(uuid, z.array(z.string().max(200)).max(50)).optional(),
    })
    .optional(),
  name: z.string().trim().min(1).max(80).optional(),
  topic: z.string().max(250).optional(),
  archived: z.boolean().optional(),
  projectId: uuid.nullable().optional(),
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).nullable().optional(),
});

const postMessageBody = messageAttachmentsBodySchema.merge(threadReplyOptionsSchema).extend({
  body: z.string().max(MAX_BODY).default(''),
  threadId: uuid.nullable().optional(),
  /** client-generated id for optimistic UI de-duplication */
  clientId: z.string().max(64).optional(),
  /** PLQ-407: tab of a private conversation (null / absent = the main tab) */
  conversationId: uuid.nullable().optional(),
});

const listQuery = z.object({
  before: z.string().datetime({ offset: true }).optional(),
  after: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  /** PLQ-407: tab of a private conversation (absent = the main tab) */
  conversation: uuid.optional(),
});

const conversationTitle = z.string().max(200);

const taskBody = z.object({
  projectId: uuid,
  boardId: uuid.optional(),
  title: z.string().trim().max(200).optional(),
  description: z.string().max(20_000).optional(),
  includeThread: z.boolean().default(true),
  priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
  assignee: z
    .object({ kind: z.enum(['user', 'agent']), id: uuid })
    .nullable()
    .optional(),
  startWorkflowId: uuid.optional(),
});

const knowledgeBody = z.object({
  scope: z.enum(['org', 'project', 'user']).default('org'),
  projectId: uuid.optional(),
  title: z.string().trim().max(200).optional(),
  note: z.string().max(10_000).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  includeThread: z.boolean().default(true),
  type: z.enum(['note', 'prd', 'adr', 'acceptance_criteria']).optional(),
});

export function registerRoutes(ctx: ModuleContext, chat: Chat, runner: AgentRunner, actions: ChatActions, choices: ChatChoices, router?: ChannelRouter): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  /** Messages are addressed by id; make sure they belong to the current org and are readable. */
  const loadMessage = async (userId: string, orgId: string, messageId: string) => {
    const message = await chat.getMessage(messageId);
    if (!message) throw notFound('Nie znaleziono wiadomości');
    const access = await chat.requireRead(userId, message.channelId);
    if (access.channel.orgId !== orgId) throw notFound('Nie znaleziono wiadomości');
    return { message, access };
  };
  const loadChannel = async (userId: string, orgId: string, channelId: string) => {
    const access = await chat.requireRead(userId, channelId);
    if (access.channel.orgId !== orgId) throw notFound('Nie znaleziono kanału');
    return access;
  };

  // ---- directory ----------------------------------------------------------------------------

  app.get('/directory', member, async (req) => {
    const org = auth.org(req);
    const [users, agents] = await Promise.all([chat.listUsers(org.id), chat.listAgents(org.id, { fresh: true })]);
    return { users, agents };
  });

  // ---- channels -----------------------------------------------------------------------------

  app.get('/channels', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    await chat.ensureDefaults(org.id, user.id);
    return { channels: await chat.listMyChannels(user.id, org.id) } satisfies ChatChannelsResponse;
  });

  app.get('/channels/browse', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const q = z.object({ q: z.string().max(100).optional(), archived: z.enum(['0', '1']).optional() }).parse(req.query);
    return { channels: await chat.browseChannels(user.id, org.id, { query: q.q ?? '', includeArchived: q.archived === '1' }) } satisfies ChatChannelsResponse;
  });

  app.post('/channels', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = createChannelBody.parse(req.body);
    const { ttlDays, ...rest } = body;
    const channel = await chat.createChannel({ orgId: org.id, userId: user.id, ...rest, ...(ttlDays !== undefined ? { ttlDays } : {}) });
    reply.code(201);
    return { channel };
  });

  app.get('/channels/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const access = await loadChannel(user.id, org.id, id);
    return { channel: await chat.summaryFor(user.id, id), canManage: access.canManage, canWrite: access.canWrite };
  });

  app.patch('/channels/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const patch = updateChannelBody.parse(req.body);
    return { channel: await chat.updateChannel(user.id, id, stripUndefined(patch)) };
  });

  // idea F3: what the router decided for messages without an @mention — channel managers only
  app.get('/channels/:id/router-log', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const access = await loadChannel(user.id, org.id, id);
    if (!access.canManage) throw forbidden('Dziennik routera widzą właściciele kanału i administratorzy');
    return { decisions: router ? await router.decisions(id) : [] };
  });

  app.put('/channels/:id/agent-runner', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const { runner } = z
      .object({
        runner: z
          .string()
          .trim()
          .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device albo device:<id>')
          .nullable(),
      })
      .parse(req.body);
    return { channel: await chat.setAgentRunner(user.id, id, runner) };
  });

  app.post('/channels/:id/join', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    return { channel: await chat.join(user.id, id) };
  });

  app.post('/channels/:id/leave', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    await chat.removeMember(user.id, id, { kind: 'user', id: user.id });
    reply.code(204);
  });

  app.get('/channels/:id/members', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    return { members: await chat.listMembers(user.id, id) };
  });

  app.post('/channels/:id/members', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const { members } = z.object({ members: z.array(mention).min(1).max(200) }).parse(req.body);
    await chat.addMembersAs(user.id, id, members);
    return { members: await chat.listMembers(user.id, id) };
  });

  app.delete('/channels/:id/members/:kind/:memberId', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const p = z.object({ id: uuid, kind: z.enum(['user', 'agent']), memberId: uuid }).parse(req.params);
    await loadChannel(user.id, org.id, p.id);
    await chat.removeMember(user.id, p.id, { kind: p.kind, id: p.memberId });
    reply.code(204);
  });

  app.post('/channels/:id/read', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const { at, conversationId, allTabs } = z
      .object({ at: z.string().datetime({ offset: true }).optional(), conversationId: uuid.nullable().optional(), allTabs: z.boolean().optional() })
      .parse(req.body ?? {});
    return await chat.markRead(user.id, id, at, conversationId ?? null, allTabs === true);
  });

  // ---- direct messages ----------------------------------------------------------------------

  app.post('/dms', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { members } = z.object({ members: z.array(mention).min(1).max(8) }).parse(req.body);
    const others = members.filter((m) => !(m.kind === 'user' && m.id === user.id));
    if (others.length === 0) throw badRequest('Wybierz co najmniej jedną osobę lub agenta');
    const valid = await chat.validateMembers(org.id, others);
    const { channelId } = await chat.ensureDirectChannel({ orgId: org.id, members: [{ kind: 'user', id: user.id }, ...valid], createdBy: user.id });
    reply.code(201);
    return { channel: await chat.summaryFor(user.id, channelId) };
  });

  // ---- conversation tabs of DMs (PLQ-407) ----------------------------------------------------

  app.get('/channels/:id/conversations', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    return await chat.conversations.list(user.id, id);
  });

  app.post('/channels/:id/conversations', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const { title } = z.object({ title: conversationTitle.optional() }).parse(req.body ?? {});
    const conversation = await chat.conversations.create(user.id, id, title !== undefined ? { title } : {});
    reply.code(201);
    return { conversation };
  });

  app.patch('/conversations/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const existing = await chat.conversations.get(id);
    if (!existing) throw notFound('Nie znaleziono rozmowy');
    await loadChannel(user.id, org.id, existing.channelId);
    const patch = z.object({ title: conversationTitle.optional(), archived: z.boolean().optional(), hidden: z.boolean().optional() }).parse(req.body ?? {});
    return { conversation: await chat.conversations.update(user.id, id, stripUndefined(patch)) };
  });

  // PLQ-436: „Kontynuuj w Hive5” — an imported Claude Code conversation goes on with the agent
  app.post('/conversations/:id/continue', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const existing = await chat.conversations.get(id);
    if (!existing) throw notFound('Nie znaleziono rozmowy');
    await loadChannel(user.id, org.id, existing.channelId);
    return { conversation: await chat.conversations.continueImport(user.id, id) };
  });

  // ---- messages -----------------------------------------------------------------------------

  app.get('/channels/:id/messages', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const { conversation, ...q } = listQuery.parse(req.query);
    if (conversation) {
      const c = await chat.conversations.get(conversation);
      if (!c || c.channelId !== id) throw notFound('Nie znaleziono rozmowy');
    }
    return (await chat.listMessages(id, { ...q, conversationId: conversation ?? null })) satisfies ChatMessagesPage;
  });

  app.post('/channels/:id/messages', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const access = await loadChannel(user.id, org.id, id);
    if (!access.canWrite) throw forbidden(access.channel.archivedAt ? 'Kanał jest zarchiwizowany' : 'Nie możesz pisać w tym kanale');
    const body = postMessageBody.parse(req.body);
    const message = await chat.createMessage({
      channelId: id,
      author: { kind: 'user', id: user.id },
      body: body.body,
      threadId: body.threadId ?? null,
      attachmentIds: body.attachmentIds,
      ...(body.threadId && body.alsoSendToChannel ? { alsoSendToChannel: true } : {}),
      ...(body.clientId ? { metadata: { clientId: body.clientId } } : {}),
      ...(body.conversationId ? { conversationId: body.conversationId } : {}),
    });
    reply.code(201);
    return { message };
  });

  app.get('/messages/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const { message } = await loadMessage(user.id, org.id, id);
    return { message };
  });

  app.get('/messages/:id/thread', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadMessage(user.id, org.id, id);
    const thread = await chat.getThread(id);
    if (!thread) throw notFound('Nie znaleziono wątku');
    return { ...thread, subscription: await chat.prefs.getThread(user.id, thread.root.id) };
  });

  app.get('/messages/:id/transcript', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadMessage(user.id, org.id, id);
    const { thread } = z.object({ thread: z.enum(['0', '1']).default('1') }).parse(req.query);
    return { transcript: await chat.getThreadTranscript({ messageId: id, includeThread: thread === '1' }) };
  });

  app.patch('/messages/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadMessage(user.id, org.id, id);
    const { body } = z.object({ body: z.string().max(MAX_BODY) }).parse(req.body);
    return { message: await chat.editMessage(user.id, id, body) };
  });

  app.delete('/messages/:id', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const { message } = await loadMessage(user.id, org.id, id);
    if (runner.isActive(message.id)) await runner.cancel(message.id);
    await chat.deleteMessage(user.id, id);
    reply.code(204);
  });

  app.post('/messages/:id/reactions', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadMessage(user.id, org.id, id);
    const { emoji } = z.object({ emoji: z.string().min(1).max(64) }).parse(req.body);
    return { reactions: await chat.toggleReaction(user.id, id, emoji) };
  });

  app.post('/messages/:id/cancel', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const { access } = await loadMessage(user.id, org.id, id);
    if (!access.canWrite) throw forbidden('Nie możesz przerwać tej odpowiedzi');
    return { cancelled: await runner.cancel(id) };
  });

  /** choice card (hive tool `ask_choices`): the answer is posted as the person's reply */
  app.post('/messages/:id/choice', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadMessage(user.id, org.id, id);
    const body = answerChoiceBodySchema.parse(req.body);
    const result = await choices.answer(user.id, id, { keys: body.keys, ...(body.other ? { other: body.other } : {}) });
    reply.code(201);
    return { message: result.card, reply: result.reply };
  });

  // ---- actions ------------------------------------------------------------------------------

  app.get('/task-options', member, async (req) => actions.taskOptions(auth.org(req).id));

  // PLQ-459 (D36): boards of a project and the channel's default board for „Utwórz zadanie z rozmowy”
  app.get('/task-boards', member, async (req) => {
    const q = z.object({ projectId: uuid.optional(), channelId: uuid.optional() }).parse(req.query);
    return actions.taskBoards({ userId: auth.user(req).id, orgId: auth.org(req).id, ...(q.projectId ? { projectId: q.projectId } : {}), ...(q.channelId ? { channelId: q.channelId } : {}) });
  });

  app.post('/messages/:id/task', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const body = taskBody.parse(req.body);
    const task = await actions.createTask({
      userId: user.id,
      orgId: org.id,
      messageId: id,
      projectId: body.projectId,
      ...(body.boardId ? { boardId: body.boardId } : {}),
      includeThread: body.includeThread,
      ...(body.title ? { title: body.title } : {}),
      ...(body.description ? { description: body.description } : {}),
      ...(body.priority ? { priority: body.priority } : {}),
      ...(body.assignee ? { assignee: body.assignee } : {}),
      ...(body.startWorkflowId ? { startWorkflowId: body.startWorkflowId } : {}),
    });
    reply.code(201);
    return { task };
  });

  app.post('/messages/:id/knowledge', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const body = knowledgeBody.parse(req.body);
    const doc = await actions.saveToKnowledge({
      userId: user.id,
      orgId: org.id,
      messageId: id,
      scope: body.scope,
      includeThread: body.includeThread,
      ...(body.projectId ? { projectId: body.projectId } : {}),
      ...(body.title ? { title: body.title } : {}),
      ...(body.note ? { note: body.note } : {}),
      ...(body.tags ? { tags: body.tags } : {}),
      ...(body.type ? { type: body.type } : {}),
    });
    reply.code(201);
    return { doc };
  });

  // ---- search -------------------------------------------------------------------------------

  app.get('/search', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    // operators: packages/contracts/src/chat-search.ts (from/in as ids, has/is/dates also inside q)
    const { q, channelId, limit, ...filters } = chatSearchParamsSchema.parse(req.query);
    return { results: await chat.search(user.id, org.id, q, { ...(channelId ? { channelId } : {}), ...(limit ? { limit } : {}), filters: stripUndefined(filters) }) };
  });
}

function stripUndefined<T extends Record<string, unknown>>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}
