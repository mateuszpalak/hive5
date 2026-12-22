import { inboxConversationId, snoozeReminderBodySchema, type Id, type Reminder, type RemindersWidgetResponse } from '@hive/contracts';
import { badRequest, notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import type { InboxRoutes } from './access.ts';
import { idParams } from './schemas.ts';

const OPEN_REMINDERS_LIMIT = 200;

export function registerReminderRoutes(rt: InboxRoutes): void {
  const { ctx, repo, changed, member } = rt;

  const reminders = () => ctx.services.chat.reminders;

  async function requireOwnReminder(orgId: Id, userId: Id, id: Id): Promise<void> {
    const r = await reminders().get(userId, id);
    if (!r || r.orgId !== orgId) throw notFound(sm('reminderNotFound'));
  }

  ctx.app.post('/inbox/reminders/:id/snooze', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = routeParams(req, idParams);
    const { remindAt } = parseRequest(snoozeReminderBodySchema, req.body);
    if (Date.parse(remindAt) <= Date.now()) throw badRequest(sm('reminderTimeMustFuture'));
    await requireOwnReminder(org.id, user.id, id);
    const reminder = await reminders().snooze(user.id, id, remindAt);
    const conversationId = inboxConversationId.reminder(id);
    await repo.patch(org.id, user.id, [{ id: conversationId, conversationId }], { snoozedUntil: remindAt, read: false, done: false });
    changed(user.id, conversationId);
    return { reminder, propagated: true };
  });

  ctx.app.post('/inbox/reminders/:id/done', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = routeParams(req, idParams);
    await requireOwnReminder(org.id, user.id, id);
    const reminder = await reminders().complete(user.id, id);
    const conversationId = inboxConversationId.reminder(id);
    await repo.patch(org.id, user.id, [{ id: conversationId, conversationId }], { done: true, read: true });
    changed(user.id, conversationId);
    return { reminder, propagated: true };
  });

  ctx.app.get('/reminders', member, async (req): Promise<RemindersWidgetResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const open = await reminders().list({ orgId: org.id, userId: user.id, status: ['pending', 'fired'], limit: OPEN_REMINDERS_LIMIT });
    const now = Date.now();
    const isDue = (r: Reminder) => r.status === 'fired' || (r.status === 'pending' && Date.parse(r.remindAt) <= now);
    const sortAt = (a: Reminder, b: Reminder) => Date.parse(a.remindAt) - Date.parse(b.remindAt);
    return {
      due: open.filter(isDue).sort(sortAt).slice(0, 20),
      upcoming: open
        .filter((r) => r.status === 'pending' && !isDue(r))
        .sort(sortAt)
        .slice(0, 20),
      source: 'service',
    };
  });
}
