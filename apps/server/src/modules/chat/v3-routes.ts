import { z } from 'zod';
import {
  CHANNEL_NOTIFICATION_LEVELS,
  MAX_CHANNEL_TTL_DAYS,
  MIN_CHANNEL_TTL_DAYS,
  REMINDER_PRESETS,
  REMINDER_STATUSES,
  THREAD_SUBSCRIPTION_STATES,
  reminderTargetSchema,
  type ReminderPreset,
  type ReminderStatus,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, notFound } from '../../sdk.ts';
import { isValidTimeZone, resolveReminderPreset } from './presets.ts';
import type { Chat } from './service.ts';

/**
 * HTTP of the v3 chat features (PLAN §15.1 p.2, p.5, p.6), under /api/chat:
 *   reminders, channel notification levels, thread follow / mute, „Przedłuż”, client activity.
 */

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const isoDate = z.string().datetime({ offset: true });
const timeZone = z
  .string()
  .max(64)
  .refine(isValidTimeZone, { message: 'Nieznana strefa czasowa' });

/** a time given explicitly (`remindAt`) or as a preset resolved in the person's zone */
const whenSchema = z.object({
  remindAt: isoDate.optional(),
  preset: z.enum(REMINDER_PRESETS).optional(),
  timeZone: timeZone.optional(),
});

function resolveWhen(when: z.infer<typeof whenSchema>, now: Date): Date {
  if (when.preset && when.preset !== 'custom') return resolveReminderPreset(when.preset as ReminderPreset, now, when.timeZone)!;
  if (when.remindAt) return new Date(when.remindAt);
  throw badRequest('Podaj termin przypomnienia');
}

const createReminderBody = whenSchema.extend({
  target: reminderTargetSchema,
  note: z.string().trim().max(2000).default(''),
});

const updateReminderBody = z.object({
  note: z.string().trim().max(2000).optional(),
  remindAt: isoDate.optional(),
  status: z.enum(['pending', 'done']).optional(),
});

const listQuery = z.object({
  /** active = pending + fired (default), due = fired, done, all */
  status: z.enum(['active', 'due', 'pending', 'done', 'all']).default('active'),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const STATUS_FILTERS: Record<z.infer<typeof listQuery>['status'], ReminderStatus[]> = {
  active: ['pending', 'fired'],
  due: ['fired'],
  pending: ['pending'],
  done: ['done'],
  all: [...REMINDER_STATUSES].filter((s) => s !== 'cancelled'),
};

export function registerV3Routes(ctx: ModuleContext, chat: Chat): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  const loadChannel = async (userId: string, orgId: string, channelId: string) => {
    const access = await chat.requireRead(userId, channelId);
    if (access.channel.orgId !== orgId) throw notFound('Nie znaleziono kanału');
    return access;
  };

  // ---- reminders (private to the owner) ----------------------------------------------------

  app.get('/reminders', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const q = listQuery.parse(req.query);
    const [reminders, summary] = await Promise.all([
      chat.reminders.list({ userId: user.id, orgId: org.id, status: STATUS_FILTERS[q.status], ...(q.limit ? { limit: q.limit } : {}) }),
      chat.reminders.summary(user.id, org.id),
    ]);
    return { reminders, summary };
  });

  app.get('/reminders/summary', member, async (req) => chat.reminders.summary(auth.user(req).id, auth.org(req).id));

  app.post('/reminders', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = createReminderBody.parse(req.body);
    if (body.target.kind === 'note' && !body.note) throw badRequest('Notatka nie może być pusta');
    const reminder = await chat.reminders.create({
      userId: user.id,
      orgId: org.id,
      target: body.target,
      note: body.note,
      remindAt: resolveWhen(body, chat.reminders.now()),
      timeZone: body.timeZone ?? null,
    });
    reply.code(201);
    return { reminder };
  });

  app.get('/reminders/:id', member, async (req) => {
    const { id } = idParam.parse(req.params);
    const reminder = await chat.reminders.get(auth.user(req).id, id);
    if (!reminder || reminder.orgId !== auth.org(req).id) throw notFound('Nie znaleziono przypomnienia');
    return { reminder };
  });

  const own = async (req: Parameters<typeof auth.user>[0], id: string) => {
    const reminder = await chat.reminders.get(auth.user(req).id, id);
    if (!reminder || reminder.orgId !== auth.org(req).id) throw notFound('Nie znaleziono przypomnienia');
    return reminder;
  };

  app.patch('/reminders/:id', member, async (req) => {
    const { id } = idParam.parse(req.params);
    await own(req, id);
    const patch = updateReminderBody.parse(req.body);
    return {
      reminder: await chat.reminders.update(auth.user(req).id, id, {
        ...(patch.note !== undefined ? { note: patch.note } : {}),
        ...(patch.remindAt !== undefined ? { remindAt: patch.remindAt } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
      }),
    };
  });

  app.post('/reminders/:id/snooze', member, async (req) => {
    const { id } = idParam.parse(req.params);
    const existing = await own(req, id);
    const when = whenSchema.parse(req.body ?? {});
    const at = resolveWhen({ ...when, ...(when.timeZone || !existing.timeZone ? {} : { timeZone: existing.timeZone }) }, chat.reminders.now());
    return { reminder: await chat.reminders.snooze(auth.user(req).id, id, at) };
  });

  app.post('/reminders/:id/complete', member, async (req) => {
    const { id } = idParam.parse(req.params);
    await own(req, id);
    return { reminder: await chat.reminders.complete(auth.user(req).id, id) };
  });

  app.delete('/reminders/:id', member, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    await own(req, id);
    await chat.reminders.remove(auth.user(req).id, id);
    reply.code(204);
  });

  // ---- notification levels & thread subscriptions ------------------------------------------

  app.put('/channels/:id/notifications', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const access = await loadChannel(user.id, org.id, id);
    const { level } = z.object({ level: z.enum(CHANNEL_NOTIFICATION_LEVELS).nullable() }).parse(req.body);
    await chat.prefs.setLevel(user.id, id, access.channel.kind, level);
    return { channel: await chat.summaryFor(user.id, id) };
  });

  const threadOf = async (userId: string, orgId: string, messageId: string) => {
    const message = await chat.getMessage(messageId);
    if (!message) throw notFound('Nie znaleziono wątku');
    const access = await loadChannel(userId, orgId, message.channelId);
    const rootId = message.threadId ?? message.id;
    return { access, rootId, channelId: message.channelId };
  };

  app.get('/messages/:id/subscription', member, async (req) => {
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const { rootId } = await threadOf(user.id, auth.org(req).id, id);
    return { threadId: rootId, ...(await chat.prefs.getThread(user.id, rootId)) };
  });

  app.put('/messages/:id/subscription', member, async (req) => {
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    const { rootId, channelId } = await threadOf(user.id, auth.org(req).id, id);
    const { state } = z.object({ state: z.enum(THREAD_SUBSCRIPTION_STATES) }).parse(req.body);
    const subscription = await chat.prefs.setThread(user.id, channelId, rootId, state);
    return { subscription, explicit: true };
  });

  // ---- temporary channels ------------------------------------------------------------------

  app.post('/channels/:id/extend', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const { id } = idParam.parse(req.params);
    await loadChannel(user.id, org.id, id);
    const { ttlDays } = z.object({ ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).optional() }).parse(req.body ?? {});
    return { channel: await chat.extendChannel(user.id, id, ttlDays) };
  });

  // ---- client activity (activeElsewhere) ---------------------------------------------------

  app.post('/activity', member, async (req, reply) => {
    const { clientId } = z.object({ clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/) }).parse(req.body);
    chat.activity.touch(auth.user(req).id, clientId);
    reply.code(204);
  });
}
