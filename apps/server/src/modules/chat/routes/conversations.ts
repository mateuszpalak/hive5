import { z } from 'zod';
import { notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { idParam, stripUndefined, type ChatRoutes } from './context.ts';

const conversationTitle = z.string().max(200);

export function registerConversationRoutes(rt: ChatRoutes): void {
  const { ctx, chat, member, loadChannel } = rt;
  const { app, auth } = ctx;

  app.get('/channels/:id/conversations', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    return await chat.conversations.list(user.id, id);
  });

  app.post('/channels/:id/conversations', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    const { title } = parseRequest(z.object({ title: conversationTitle.optional() }), req.body ?? {});
    const conversation = await chat.conversations.create(user.id, id, title !== undefined ? { title } : {});
    reply.code(201);
    return { conversation };
  });

  app.patch('/conversations/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const existing = await chat.conversations.get(id);
    if (!existing) throw notFound(sm('conversationNotFound'));
    await loadChannel(user.id, org.id, existing.channelId);
    const patch = parseRequest(z.object({ title: conversationTitle.optional(), archived: z.boolean().optional(), hidden: z.boolean().optional() }), req.body ?? {});
    return { conversation: await chat.conversations.update(user.id, id, stripUndefined(patch)) };
  });

  app.delete('/conversations/:id', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const existing = await chat.conversations.get(id);
    if (!existing) throw notFound(sm('conversationNotFound'));
    await loadChannel(user.id, org.id, existing.channelId);
    await chat.conversations.remove(user.id, id);
    reply.code(204);
  });

  app.post('/conversations/:id/continue', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const existing = await chat.conversations.get(id);
    if (!existing) throw notFound(sm('conversationNotFound'));
    await loadChannel(user.id, org.id, existing.channelId);
    return { conversation: await chat.conversations.continueImport(user.id, id) };
  });
}
