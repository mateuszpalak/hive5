import { z } from 'zod';
import { messageAttachmentsBodySchema, threadReplyOptionsSchema, type ChatMessagesPage } from '@hive/contracts';
import { forbidden, notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { MAX_BODY } from '../service.ts';
import { idParam, uuid, type ChatRoutes } from './context.ts';

const postMessageBody = messageAttachmentsBodySchema.merge(threadReplyOptionsSchema).extend({
  body: z.string().max(MAX_BODY).default(''),
  threadId: uuid.nullable().optional(),
  clientId: z.string().max(64).optional(),
  conversationId: uuid.nullable().optional(),
  planFirst: z.boolean().optional(),
  runnerTarget: z
    .string()
    .regex(/^device:[0-9a-f-]{36}$/i)
    .optional(),
  repoId: uuid.optional(),
});

const listQuery = z.object({
  before: z.string().datetime({ offset: true }).optional(),
  after: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  conversation: uuid.optional(),
});

export function registerMessageRoutes(rt: ChatRoutes): void {
  const { ctx, chat, runner, member, loadChannel, loadMessage } = rt;
  const { app, auth } = ctx;

  app.get('/channels/:id/messages', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    const { conversation, ...q } = parseRequest(listQuery, req.query);
    if (conversation) {
      const c = await chat.conversations.get(conversation);
      if (!c || c.channelId !== id) throw notFound(sm('conversationNotFound'));
    }
    return (await chat.listMessages(id, { ...q, conversationId: conversation ?? null })) satisfies ChatMessagesPage;
  });

  app.post('/channels/:id/messages', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const access = await loadChannel(user.id, org.id, id);
    if (!access.canWrite) throw forbidden(access.channel.archivedAt ? sm('channelArchived') : sm('cannotWriteChannel'));
    const body = parseRequest(postMessageBody, req.body);
    const message = await chat.createMessage({
      channelId: id,
      author: { kind: 'user', id: user.id },
      body: body.body,
      threadId: body.threadId ?? null,
      attachmentIds: body.attachmentIds,
      ...(body.threadId && body.alsoSendToChannel ? { alsoSendToChannel: true } : {}),
      ...(body.clientId || body.planFirst || body.runnerTarget || body.repoId
        ? {
            metadata: {
              ...(body.clientId ? { clientId: body.clientId } : {}),
              ...(body.planFirst ? { planFirst: true } : {}),
              ...(body.runnerTarget || body.repoId ? { runWhere: { ...(body.runnerTarget ? { runnerTarget: body.runnerTarget } : {}), ...(body.repoId ? { repoId: body.repoId } : {}) } } : {}),
            },
          }
        : {}),
      ...(body.conversationId ? { conversationId: body.conversationId } : {}),
    });
    reply.code(201);
    return { message };
  });

  app.get('/messages/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const { message } = await loadMessage(user.id, org.id, id);
    return { message };
  });

  app.get('/messages/:id/thread', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadMessage(user.id, org.id, id);
    const thread = await chat.getThread(id);
    if (!thread) throw notFound(sm('threadNotFound'));
    return { ...thread, subscription: await chat.prefs.getThread(user.id, thread.root.id) };
  });

  app.get('/messages/:id/transcript', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadMessage(user.id, org.id, id);
    const { thread } = parseRequest(z.object({ thread: z.enum(['0', '1']).default('1') }), req.query);
    return { transcript: await chat.getThreadTranscript({ messageId: id, includeThread: thread === '1' }) };
  });

  app.patch('/messages/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadMessage(user.id, org.id, id);
    const { body } = parseRequest(z.object({ body: z.string().max(MAX_BODY) }), req.body);
    return { message: await chat.editMessage(user.id, id, body) };
  });

  app.delete('/messages/:id', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const { message } = await loadMessage(user.id, org.id, id);
    if (runner.isActive(message.id)) await runner.cancel(message.id);
    await chat.deleteMessage(user.id, id);
    reply.code(204);
  });
}
