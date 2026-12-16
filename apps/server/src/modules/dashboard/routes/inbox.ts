import { z } from 'zod';
import { INBOX_FILTERS, inboxItemMatches, type InboxCountResponse, type InboxResponse } from '@hive/contracts';
import { badRequest, sm, parseRequest } from '../../../sdk.ts';
import { buildResponse, countBadge } from '../inbox.ts';
import type { InboxRoutes } from './access.ts';
import { listQuery, MAX_STATE_ITEMS, stateBody, uuid } from './schemas.ts';

export function registerInboxRoutes(rt: InboxRoutes): void {
  const { ctx, repo, collect, requireInbox, checkProject, changed, member } = rt;

  ctx.app.get('/inbox', member, async (req): Promise<InboxResponse> => {
    const who = await requireInbox(req);
    const q = parseRequest(listQuery, req.query);
    if (q.filter === 'project' && !q.projectId) throw badRequest(sm('chooseProject'));
    await checkProject(who.orgId, q.projectId);
    const { items, unavailable } = await collect({
      ...who,
      projectId: q.projectId ?? null,
    });
    return buildResponse(items, {
      filter: q.filter,
      projectId: q.projectId ?? null,
      before: q.before ?? null,
      limit: q.limit,
      unavailable,
    });
  });

  ctx.app.get('/inbox/count', member, async (req): Promise<InboxCountResponse> => {
    const who = await requireInbox(req);
    const q = parseRequest(z.object({ projectId: uuid.optional() }), req.query);
    await checkProject(who.orgId, q.projectId);
    const { items } = await collect({ ...who, projectId: q.projectId ?? null });
    return countBadge(items, q.projectId ?? null);
  });

  ctx.app.post('/inbox/state', member, async (req) => {
    const who = await requireInbox(req);
    const body = parseRequest(stateBody, req.body);
    if (body.snoozedUntil && Date.parse(body.snoozedUntil) <= Date.now()) throw badRequest(sm('snoozeTimeMustFuture'));
    await repo.patch(who.orgId, who.userId, body.items, {
      ...(body.read !== undefined ? { read: body.read } : {}),
      ...(body.done !== undefined ? { done: body.done } : {}),
      ...(body.snoozedUntil !== undefined
        ? {
            snoozedUntil: body.snoozedUntil,
            ...(body.snoozedUntil
              ? {
                  ...(body.read === undefined ? { read: false } : {}),
                  ...(body.done === undefined ? { done: false } : {}),
                }
              : {}),
          }
        : {}),
    });
    changed(who.userId, body.items.length === 1 ? body.items[0]!.conversationId : undefined);
    return { ok: true };
  });

  ctx.app.post('/inbox/read-all', member, async (req) => {
    const who = await requireInbox(req);
    const body = parseRequest(
      z.object({
        filter: z.enum(INBOX_FILTERS).default('all'),
        projectId: uuid.nullable().optional(),
      }),
      req.body ?? {},
    );
    await checkProject(who.orgId, body.projectId ?? undefined);
    const { items } = await collect({
      ...who,
      projectId: body.projectId ?? null,
    });
    const unread = items.filter((i) => i.unread && inboxItemMatches(i, body.filter, body.projectId ?? null)).map((i) => ({ id: i.id, conversationId: i.conversationId }));
    for (let i = 0; i < unread.length; i += MAX_STATE_ITEMS) await repo.patch(who.orgId, who.userId, unread.slice(i, i + MAX_STATE_ITEMS), { read: true });
    if (unread.length) changed(who.userId);
    return { marked: unread.length };
  });
}
