import { z } from 'zod';
import { MAX_CHANNEL_TTL_DAYS, MIN_CHANNEL_TTL_DAYS, type ChatChannelsResponse } from '@hive/contracts';
import { badRequest, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { idParam, mention, stripUndefined, uuid, type ChatRoutes } from './context.ts';

const createChannelBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(['public', 'private']).default('public'),
  topic: z.string().max(250).default(''),
  projectId: uuid.nullable().optional(),
  members: z.array(mention).max(200).default([]),
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).nullable().optional(),
});

const updateChannelBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  topic: z.string().max(250).optional(),
  archived: z.boolean().optional(),
  projectId: uuid.nullable().optional(),
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).nullable().optional(),
});

export function registerChannelRoutes(rt: ChatRoutes): void {
  const { ctx, chat, member, loadChannel } = rt;
  const { app, auth } = ctx;

  app.get('/channels', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    await chat.ensureDefaults(org.id, user.id);
    return { channels: await chat.listMyChannels(user.id, org.id) } satisfies ChatChannelsResponse;
  });

  app.get('/channels/browse', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const q = parseRequest(z.object({ q: z.string().max(100).optional(), archived: z.enum(['0', '1']).optional() }), req.query);
    return { channels: await chat.browseChannels(user.id, org.id, { query: q.q ?? '', includeArchived: q.archived === '1' }) } satisfies ChatChannelsResponse;
  });

  app.post('/channels', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = parseRequest(createChannelBody, req.body);
    const { ttlDays, ...rest } = body;
    const channel = await chat.createChannel({ orgId: org.id, userId: user.id, ...rest, ...(ttlDays !== undefined ? { ttlDays } : {}) });
    reply.code(201);
    return { channel };
  });

  app.get('/channels/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    const access = await loadChannel(user.id, org.id, id);
    return { channel: await chat.summaryFor(user.id, id), canManage: access.canManage, canWrite: access.canWrite };
  });

  app.patch('/channels/:id', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    const patch = parseRequest(updateChannelBody, req.body);
    return { channel: await chat.updateChannel(user.id, id, stripUndefined(patch)) };
  });

  app.post('/channels/:id/join', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    return { channel: await chat.join(user.id, id) };
  });

  app.post('/channels/:id/leave', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    await chat.removeMember(user.id, id, { kind: 'user', id: user.id });
    reply.code(204);
  });

  app.post('/channels/:id/read', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    const { at, conversationId, allTabs } = parseRequest(
      z.object({ at: z.string().datetime({ offset: true }).optional(), conversationId: uuid.nullable().optional(), allTabs: z.boolean().optional() }),
      req.body ?? {},
    );
    return await chat.markRead(user.id, id, at, conversationId ?? null, allTabs === true);
  });

  app.post('/dms', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { members } = parseRequest(z.object({ members: z.array(mention).min(1).max(8) }), req.body);
    const others = members.filter((m) => !(m.kind === 'user' && m.id === user.id));
    if (others.length === 0) throw badRequest(sm('chooseLeastOnePersonAgent'));
    const valid = await chat.validateMembers(org.id, others);
    const { channelId } = await chat.ensureDirectChannel({ orgId: org.id, members: [{ kind: 'user', id: user.id }, ...valid], createdBy: user.id });
    reply.code(201);
    return { channel: await chat.summaryFor(user.id, channelId) };
  });
}
