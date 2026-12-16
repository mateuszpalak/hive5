import { inboxConversationId, snoozeReminderBodySchema, type Id, type Reminder, type RemindersWidgetResponse } from '@hive/contracts';
import { badRequest, notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { listReminders } from '../inbox-sources.ts';
import { remindersService } from '../shims.ts';
import type { InboxRoutes } from './access.ts';
import { idParams } from './schemas.ts';

export function registerReminderRoutes(rt: InboxRoutes): void {
  const { ctx, repo, changed, member } = rt;

  async function ownReminder(orgId: Id, userId: Id, id: Id): Promise<Reminder> {
    const svc = remindersService(ctx);
    const r = svc ? await svc.get({ id, userId }) : (await listReminders(null, repo, orgId, userId)).reminders.find((x) => x.id === id);
    if (!r || r.userId !== userId || r.orgId !== orgId) throw notFound(sm('reminderNotFound'));
    return r;
  }

  ctx.app.post('/inbox/reminders/:id/snooze', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = routeParams(req, idParams);
    const { remindAt } = parseRequest(snoozeReminderBodySchema, req.body);
    if (Date.parse(remindAt) <= Date.now()) throw badRequest(sm('reminderTimeMustFuture'));
    const current = await ownReminder(org.id, user.id, id);
    const svc = remindersService(ctx);
    const reminder = svc
      ? await svc.snooze({ id, userId: user.id, remindAt })
      : {
          ...current,
          status: 'pending' as const,
          remindAt,
          snoozeCount: current.snoozeCount + 1,
          firedAt: null,
          updatedAt: new Date().toISOString(),
        };
    if (!svc) await repo.mirrorReminder(reminder);
    const conversationId = inboxConversationId.reminder(id);
    await repo.patch(org.id, user.id, [{ id: conversationId, conversationId }], { snoozedUntil: remindAt, read: false, done: false });
    changed(user.id, conversationId);
    return { reminder, propagated: !!svc };
  });

  ctx.app.post('/inbox/reminders/:id/done', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = routeParams(req, idParams);
    const current = await ownReminder(org.id, user.id, id);
    const svc = remindersService(ctx);
    const now = new Date().toISOString();
    const reminder = svc
      ? await svc.complete({ id, userId: user.id })
      : {
          ...current,
          status: 'done' as const,
          completedAt: now,
          updatedAt: now,
        };
    if (!svc) await repo.mirrorReminder(reminder);
    const conversationId = inboxConversationId.reminder(id);
    await repo.patch(org.id, user.id, [{ id: conversationId, conversationId }], { done: true, read: true });
    changed(user.id, conversationId);
    return { reminder, propagated: !!svc };
  });

  ctx.app.get('/reminders', member, async (req): Promise<RemindersWidgetResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { reminders, source } = await listReminders(remindersService(ctx), repo, org.id, user.id);
    const now = Date.now();
    const isDue = (r: Reminder) => r.status === 'fired' || (r.status === 'pending' && Date.parse(r.remindAt) <= now);
    const sortAt = (a: Reminder, b: Reminder) => Date.parse(a.remindAt) - Date.parse(b.remindAt);
    return {
      due: reminders.filter(isDue).sort(sortAt).slice(0, 20),
      upcoming: reminders
        .filter((r) => r.status === 'pending' && !isDue(r))
        .sort(sortAt)
        .slice(0, 20),
      source,
    };
  });
}
