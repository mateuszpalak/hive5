import { chatSearchParamsSchema } from '@hive/contracts';
import { stripUndefined, type ChatRoutes } from './context.ts';
import { parseRequest } from '../../../sdk.ts';

export function registerDirectoryRoutes(rt: ChatRoutes): void {
  const { ctx, chat, member } = rt;
  const { app, auth } = ctx;

  app.get('/directory', member, async (req) => {
    const org = auth.org(req);
    const [users, all] = await Promise.all([chat.listUsers(org.id), chat.listAgents(org.id, { fresh: true })]);
    const runs = ctx.services.optional('chatAgents');
    const userId = auth.user(req).id;
    const agents = await Promise.all(all.map(async (a) => (a.statusLine?.runId && !(runs && (await runs.canReadRun(userId, a.statusLine.runId).catch(() => false))) ? { ...a, statusLine: null } : a)));
    return { users, agents };
  });

  app.get('/search', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { q, channelId, limit, ...filters } = parseRequest(chatSearchParamsSchema, req.query);
    return { results: await chat.search(user.id, org.id, q, { ...(channelId ? { channelId } : {}), ...(limit ? { limit } : {}), filters: stripUndefined(filters) }) };
  });
}
