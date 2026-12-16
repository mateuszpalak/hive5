import { z } from 'zod';
import { routeParams, parseRequest } from '../../../sdk.ts';
import { idParam, mention, uuid, type ChatRoutes } from './context.ts';

const memberParams = z.object({ id: uuid, kind: z.enum(['user', 'agent']), memberId: uuid });

export function registerMemberRoutes(rt: ChatRoutes): void {
  const { ctx, chat, member, loadChannel } = rt;
  const { app, auth } = ctx;

  app.get('/channels/:id/members', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    return { members: await chat.listMembers(user.id, id) };
  });

  app.post('/channels/:id/members', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = routeParams(req, idParam);
    await loadChannel(user.id, org.id, id);
    const { members } = parseRequest(z.object({ members: z.array(mention).min(1).max(200) }), req.body);
    await chat.addMembersAs(user.id, id, members);
    return { members: await chat.listMembers(user.id, id) };
  });

  app.delete('/channels/:id/members/:kind/:memberId', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const p = routeParams(req, memberParams);
    await loadChannel(user.id, org.id, p.id);
    await chat.removeMember(user.id, p.id, { kind: p.kind, id: p.memberId });
    reply.code(204);
  });
}
