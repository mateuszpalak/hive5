import {
  inboxConversationId,
  type DashboardContributor,
  type Id,
  type InboxContributor,
  type InboxItem,
  type IsoDate,
  type Reminder,
  type ReminderStatus,
  type ReminderTarget,
  type ServerLocale,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, notFound, renderServerMessage, sm } from '../../sdk.ts';
import { previewText } from './mentions.ts';
import { isValidTimeZone } from './presets.ts';
import type { Chat } from './service.ts';
import type { ChatRemindersService } from './types.ts';

/**
 * PLAN §15.1 p.2: "Remind me later". Reminders belong to one person (every query is scoped
 * to the owner; others get 404). A reminder points at a chat message or is a plain note. The
 * sweeper (`fireDue`) turns due reminders into `fired` and notifies the owner; they stay due in
 * the reminders panel, the inbox and on the dashboard until snoozed, done or deleted.
 */

export const MAX_ACTIVE_REMINDERS = 500;
/** how far ahead a reminder may be set */
export const MAX_REMINDER_AHEAD_MS = 2 * 366 * 86_400_000;
/** tolerance for clocks / slow requests when the time is "now" */
const PAST_TOLERANCE_MS = 60_000;

interface ReminderRow {
  id: Id;
  orgId: Id;
  userId: Id;
  targetKind: 'message' | 'note';
  channelId: Id | null;
  messageId: Id | null;
  threadId: Id | null;
  note: string;
  remindAt: string;
  timeZone: string | null;
  status: ReminderStatus;
  snoozeCount: number;
  firedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  // preview (LEFT JOINs; null when not readable / deleted)
  pChannelName: string | null;
  pChannelKind: string | null;
  pAuthorName: string | null;
  pAuthorKind: string | null;
  pBody: string | null;
  pProjectId: Id | null;
  pReadable: boolean | null;
}

const REMINDER_SELECT = `
  SELECT r.id, r.org_id, r.user_id, r.target_kind, r.channel_id, r.message_id, r.thread_id, r.note, r.remind_at, r.time_zone,
         r.status, r.snooze_count, r.fired_at, r.completed_at, r.created_at, r.updated_at,
         c.name AS p_channel_name, c.kind AS p_channel_kind, c.project_id AS p_project_id,
         coalesce(u.name, CASE m.author_kind WHEN 'system' THEN 'Hive5' WHEN 'agent' THEN 'Agent' END) AS p_author_name, m.author_kind AS p_author_kind,
         CASE WHEN m.deleted_at IS NULL THEN m.body END AS p_body,
         (c.id IS NOT NULL AND c.org_id = r.org_id AND (c.kind = 'public' OR EXISTS (
           SELECT 1 FROM chat_channel_members cm WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = r.user_id
         ))) AS p_readable
  FROM chat_reminders r
  LEFT JOIN chat_channels c ON c.id = r.channel_id
  LEFT JOIN chat_messages m ON m.id = r.message_id
  LEFT JOIN users u ON m.author_kind = 'user' AND u.id = m.author_id`;

export function messageLink(channelId: Id, messageId: Id, threadId: Id | null): string {
  return `/chat/${channelId}?${threadId ? `thread=${threadId}&` : ''}message=${messageId}`;
}

export const REMINDERS_PAGE = '/chat/reminders';

function toReminder(r: ReminderRow): Reminder & { projectId: Id | null; timeZone: string | null } {
  const target: ReminderTarget =
    r.targetKind === 'message' && r.channelId && r.messageId ? { kind: 'message', channelId: r.channelId, messageId: r.messageId, threadId: r.threadId } : { kind: 'note' };
  const readable = target.kind === 'message' && r.pReadable === true && r.pBody !== null;
  const channelName = r.pChannelKind === 'dm' || r.pChannelKind === 'group_dm' ? 'Direct message' : `#${r.pChannelName ?? ''}`;
  return {
    id: r.id,
    orgId: r.orgId,
    userId: r.userId,
    target,
    note: r.note,
    remindAt: r.remindAt,
    status: r.status,
    snoozeCount: r.snoozeCount,
    firedAt: r.firedAt,
    completedAt: r.completedAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    timeZone: r.timeZone,
    projectId: readable ? r.pProjectId : null,
    preview:
      readable && target.kind === 'message'
        ? { channelName, authorName: r.pAuthorName ?? 'User', excerpt: previewText(r.pBody ?? '', 200), link: messageLink(target.channelId, target.messageId, target.threadId) }
        : null,
  };
}

export type ChatReminder = ReturnType<typeof toReminder>;

function toDate(v: IsoDate | Date): Date {
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) throw badRequest(sm('invalidReminderDate'));
  return d;
}

export class ChatReminders implements ChatRemindersService {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;
  /** clock (tests) */
  now: () => Date = () => new Date();

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  get #db() {
    return this.#ctx.db;
  }

  async #load(id: Id, db: Queryable = this.#db): Promise<ChatReminder | null> {
    const [row] = await db.unsafe<ReminderRow[]>(`${REMINDER_SELECT} WHERE r.id = $1`, [id]);
    return row ? toReminder(row) : null;
  }

  async #emit(reminder: Reminder, change: 'created' | 'updated' | 'deleted'): Promise<void> {
    const audience = { users: [reminder.userId] };
    await this.#ctx.bus.emit('reminder.changed', { reminder, change }, { audience });
    await this.#ctx.bus.emit('inbox.changed', { userId: reminder.userId, conversationId: inboxConversationId.reminder(reminder.id) }, { audience });
  }

  #checkTime(at: Date): void {
    const now = this.now().getTime();
    if (at.getTime() < now - PAST_TOLERANCE_MS) throw badRequest(sm('chooseTimeFuture'));
    if (at.getTime() > now + MAX_REMINDER_AHEAD_MS) throw badRequest(sm('reminderSetMostTwoYearsAhead'));
  }

  async get(userId: Id, reminderId: Id): Promise<ChatReminder | null> {
    const r = await this.#load(reminderId);
    return r && r.userId === userId ? r : null;
  }

  async #own(userId: Id, reminderId: Id): Promise<ChatReminder> {
    const r = await this.get(userId, reminderId);
    if (!r) throw notFound(sm('reminderNotFound'));
    return r;
  }

  async list(input: { userId: Id; orgId: Id; status?: ReminderStatus[]; limit?: number; before?: IsoDate | null }): Promise<ChatReminder[]> {
    const statuses = input.status?.length ? input.status : (['pending', 'fired'] as ReminderStatus[]);
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    const rows = await this.#db.unsafe<ReminderRow[]>(
      `${REMINDER_SELECT}
       WHERE r.user_id = $1 AND r.org_id = $2 AND r.status = ANY($3::text[]) AND ($4::timestamptz IS NULL OR r.remind_at < $4::timestamptz)
       -- due ones first (most recent first), then upcoming (soonest first), then the rest (newest first)
       ORDER BY CASE r.status WHEN 'fired' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                CASE WHEN r.status = 'pending' THEN r.remind_at END ASC,
                coalesce(r.completed_at, r.fired_at, r.remind_at) DESC
       LIMIT $5`,
      [input.userId, input.orgId, statuses, input.before ?? null, limit] as never[],
    );
    return rows.map(toReminder);
  }

  async summary(userId: Id, orgId: Id): Promise<{ due: number; next: IsoDate | null }> {
    const [row] = await this.#db<{ due: number; next: string | null }[]>`
      SELECT count(*) FILTER (WHERE status = 'fired')::int AS due,
             min(remind_at) FILTER (WHERE status = 'pending') AS next
      FROM chat_reminders WHERE user_id = ${userId} AND org_id = ${orgId} AND status IN ('pending', 'fired')`;
    return { due: row?.due ?? 0, next: row?.next ?? null };
  }

  async due(input: { userId: Id; orgId: Id; limit?: number }): Promise<{ due: number; next: IsoDate | null; items: ChatReminder[] }> {
    const [summary, items] = await Promise.all([this.summary(input.userId, input.orgId), this.list({ userId: input.userId, orgId: input.orgId, status: ['fired'], limit: input.limit ?? 50 })]);
    return { ...summary, items };
  }

  async create(input: { userId: Id; orgId: Id; target: ReminderTarget; note?: string; remindAt: IsoDate | Date; timeZone?: string | null }): Promise<ChatReminder> {
    const at = toDate(input.remindAt);
    this.#checkTime(at);
    const note = (input.note ?? '').trim().slice(0, 2000);
    const tz = input.timeZone && isValidTimeZone(input.timeZone) ? input.timeZone : null;
    let channelId: Id | null = null;
    let messageId: Id | null = null;
    let threadId: Id | null = null;
    if (input.target.kind === 'message') {
      const message = await this.#chat.getMessage(input.target.messageId);
      if (!message || message.deletedAt || message.channelId !== input.target.channelId) throw notFound(sm('messageNotFound'));
      const access = await this.#chat.requireRead(input.userId, message.channelId);
      if (access.channel.orgId !== input.orgId) throw notFound(sm('messageNotFound'));
      channelId = message.channelId;
      messageId = message.id;
      threadId = message.threadId;
    } else if (!note) throw badRequest(sm('noteCannotEmpty'));

    const id = await this.#db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`chat-reminders:${input.userId}`}))`;
      const [count] = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM chat_reminders WHERE user_id = ${input.userId} AND status IN ('pending', 'fired')`;
      if ((count?.n ?? 0) >= MAX_ACTIVE_REMINDERS) throw badRequest(sm('alreadyActiveRemindersFinishRemoveSome', { MAX_ACTIVE_REMINDERS }));
      const [row] = await tx<{ id: Id }[]>`
        INSERT INTO chat_reminders (org_id, user_id, target_kind, channel_id, message_id, thread_id, note, remind_at, time_zone)
        VALUES (${input.orgId}, ${input.userId}, ${input.target.kind}, ${channelId}, ${messageId}, ${threadId}, ${note}, ${at.toISOString()}, ${tz})
        RETURNING id`;
      return row!.id;
    });
    const reminder = (await this.#load(id))!;
    await this.#emit(reminder, 'created');
    // a time that is already due fires right away
    if (at.getTime() <= this.now().getTime()) return (await this.fireDue()).find((r) => r.id === id) ?? reminder;
    return reminder;
  }

  async update(userId: Id, reminderId: Id, patch: { note?: string; remindAt?: IsoDate; status?: 'pending' | 'done' }): Promise<ChatReminder> {
    const existing = await this.#own(userId, reminderId);
    if (existing.status === 'cancelled') throw badRequest(sm('reminderCancelled'));
    const sets: Record<string, unknown> = {};
    if (patch.note !== undefined) {
      const note = patch.note.trim().slice(0, 2000);
      if (!note && existing.target.kind === 'note') throw badRequest(sm('noteCannotEmpty'));
      sets['note'] = note;
    }
    if (patch.remindAt !== undefined) {
      const at = toDate(patch.remindAt);
      this.#checkTime(at);
      sets['remindAt'] = at.toISOString();
      if (patch.status !== 'done') Object.assign(sets, { status: 'pending', firedAt: null, completedAt: null });
    }
    if (patch.status === 'done') Object.assign(sets, { status: 'done', completedAt: this.now().toISOString() });
    else if (patch.status === 'pending' && patch.remindAt === undefined) {
      if (new Date(existing.remindAt).getTime() <= this.now().getTime()) throw badRequest(sm('giveNewReminderTime'));
      Object.assign(sets, { status: 'pending', firedAt: null, completedAt: null });
    }
    if (!Object.keys(sets).length) return existing;
    await this.#db`UPDATE chat_reminders SET ${this.#db(sets as Record<string, string>)} WHERE id = ${reminderId} AND user_id = ${userId}`;
    const reminder = (await this.#load(reminderId))!;
    await this.#emit(reminder, 'updated');
    return reminder;
  }

  async snooze(userId: Id, reminderId: Id, remindAt: IsoDate | Date): Promise<ChatReminder> {
    const existing = await this.#own(userId, reminderId);
    if (existing.status === 'cancelled') throw badRequest(sm('reminderCancelled'));
    const at = toDate(remindAt);
    this.#checkTime(at);
    await this.#db`
      UPDATE chat_reminders SET remind_at = ${at.toISOString()}, status = 'pending', fired_at = NULL, completed_at = NULL,
        snooze_count = snooze_count + 1
      WHERE id = ${reminderId} AND user_id = ${userId}`;
    const reminder = (await this.#load(reminderId))!;
    await this.#emit(reminder, 'updated');
    return reminder;
  }

  async complete(userId: Id, reminderId: Id): Promise<ChatReminder> {
    await this.#own(userId, reminderId);
    await this.#db`
      UPDATE chat_reminders SET status = 'done', completed_at = coalesce(completed_at, ${this.now().toISOString()}::timestamptz)
      WHERE id = ${reminderId} AND user_id = ${userId} AND status <> 'cancelled'`;
    const reminder = (await this.#load(reminderId))!;
    await this.#emit(reminder, 'updated');
    return reminder;
  }

  async remove(userId: Id, reminderId: Id): Promise<void> {
    const existing = await this.#own(userId, reminderId);
    await this.#db`DELETE FROM chat_reminders WHERE id = ${reminderId} AND user_id = ${userId}`;
    await this.#emit({ ...existing, status: 'cancelled' }, 'deleted');
  }

  /** The message was deleted: its open reminders are cancelled. */
  async cancelForMessage(messageId: Id, db: Queryable = this.#db): Promise<void> {
    const rows = await db<{ id: Id }[]>`
      UPDATE chat_reminders SET status = 'cancelled' WHERE message_id = ${messageId} AND status IN ('pending', 'fired') RETURNING id`;
    for (const { id } of rows) {
      const r = await this.#load(id);
      if (r) await this.#emit(r, 'updated');
    }
  }

  /**
   * Fire due reminders (safe with several server instances: rows are claimed with SKIP LOCKED).
   * Each fired reminder notifies its owner once and stays `fired` until handled.
   */
  async fireDue(limit = 200): Promise<ChatReminder[]> {
    const now = this.now().toISOString();
    const claimed = await this.#db<{ id: Id }[]>`
      UPDATE chat_reminders SET status = 'fired', fired_at = ${now}
      WHERE id IN (
        SELECT id FROM chat_reminders WHERE status = 'pending' AND remind_at <= ${now}
        ORDER BY remind_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
      )
      RETURNING id`;
    const out: ChatReminder[] = [];
    for (const { id } of claimed) {
      const reminder = await this.#load(id);
      if (!reminder) continue;
      out.push(reminder);
      try {
        await this.#notifyFired(reminder);
      } catch (err) {
        this.#ctx.log.warn({ err, reminderId: id }, 'reminder notification failed');
      }
    }
    return out;
  }

  async #notifyFired(reminder: ChatReminder): Promise<void> {
    const audience = { users: [reminder.userId] };
    await this.#ctx.bus.emit('reminder.fired', { reminder }, { audience });
    await this.#emit(reminder, 'updated');
    const p = reminder.preview;
    // PLQ-485 (D42): in the person's language
    const locale = await this.#ctx.identity.localeOf(reminder.userId);
    const body = reminder.note ? previewText(reminder.note) : p ? `${p.authorName} (${p.channelName}): ${p.excerpt}` : renderServerMessage(locale, sm('notify.reminderMessageGone'));
    await this.#ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          kind: 'reminder',
          title: renderServerMessage(locale, p ? sm('notify.reminderFrom', { name: p.authorName }) : sm('notify.reminder')),
          body,
          link: p?.link ?? REMINDERS_PAGE,
          createdAt: reminder.firedAt ?? this.now().toISOString(),
          ...this.#chat.activity.hints(reminder.userId),
        },
      },
      { audience },
    );
  }

  // ------------------------------------------------------------------------------------------
  // dashboard & inbox
  // ------------------------------------------------------------------------------------------

  dashboard(): DashboardContributor {
    return {
      id: 'chat.reminders',
      collect: async (q) => ({ counters: { reminders: await this.summary(q.userId, q.orgId) } }),
    };
  }

  inbox(): InboxContributor {
    return {
      id: 'chat.reminders',
      collect: async (q) => {
        if (!['all', 'reminders', 'project'].includes(q.filter)) return [];
        // due ones everywhere; upcoming ones only in the "Reminders" tab
        const status: ReminderStatus[] = q.filter === 'reminders' ? ['fired', 'pending'] : ['fired'];
        const list = await this.list({ userId: q.userId, orgId: q.orgId, status, limit: q.limit, before: q.before ?? null });
        return list.filter((r) => q.projectId === null || r.projectId === null || r.projectId === q.projectId).map((r) => toInboxItem(r, q.locale ?? 'en'));
      },
    };
  }
}

export function toInboxItem(r: ChatReminder, locale: ServerLocale = 'en'): InboxItem {
  const p = r.preview;
  const target = r.target;
  const due = r.status === 'fired';
  return {
    id: inboxConversationId.reminder(r.id),
    conversationId: inboxConversationId.reminder(r.id),
    kind: 'reminder',
    tags: ['reminders'],
    // PLQ-490 (D42): in the viewer's language
    title: renderServerMessage(locale, p ? sm('card.reminderFromIn', { name: p.authorName, channel: p.channelName }) : sm('notify.reminder')),
    preview: r.note || p?.excerpt || '',
    link: p?.link ?? REMINDERS_PAGE,
    at: due ? (r.firedAt ?? r.remindAt) : r.remindAt,
    unread: due,
    needsAction: false,
    projectId: r.projectId,
    ...(target.kind === 'message' ? { channelId: target.channelId, threadId: target.threadId, messageId: target.messageId } : {}),
    from: p ? { kind: 'system', name: p.authorName } : { kind: 'system', name: 'Hive5' },
    reply: target.kind === 'message' && p ? { kind: 'message', channelId: target.channelId, threadId: target.threadId ?? target.messageId } : { kind: 'none' },
    ref: { reminderId: r.id, status: r.status },
  };
}
