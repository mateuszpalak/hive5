import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLAN §15.1 p.2 — „Przypomnij mi później”. A reminder belongs to one person and nobody else sees
 * it. It points at a chat message or is a plain note. When it fires it shows up in the inbox and on
 * the dashboard (and as a notification of kind `reminder`); it can be snoozed or marked done.
 */

export type ReminderTarget =
  | { kind: 'message'; channelId: Id; messageId: Id; threadId: Id | null }
  | { kind: 'note' };

/**
 * - pending   — waiting for `remindAt`
 * - fired     — time has come; shown in the inbox until done / snoozed
 * - done      — dismissed by the owner
 * - cancelled — deleted (or the message disappeared)
 */
export type ReminderStatus = 'pending' | 'fired' | 'done' | 'cancelled';
export const REMINDER_STATUSES = ['pending', 'fired', 'done', 'cancelled'] as const satisfies readonly ReminderStatus[];

export interface Reminder {
  id: Id;
  orgId: Id;
  /** owner — the only person who can see the reminder */
  userId: Id;
  target: ReminderTarget;
  /** note text (required for `note`, optional comment for `message`) */
  note: string;
  remindAt: IsoDate;
  status: ReminderStatus;
  /** how many times it was snoozed */
  snoozeCount: number;
  firedAt: IsoDate | null;
  completedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  /** message preview resolved by the server for lists (absent for notes / deleted messages) */
  preview?: ReminderMessagePreview | null;
}

export interface ReminderMessagePreview {
  channelName: string;
  authorName: string;
  excerpt: string;
  /** in-app link to the message */
  link: string;
}

/** Snooze / create presets (UI order). `custom` = explicit `remindAt`. */
export type ReminderPreset = '20m' | '1h' | '3h' | 'tomorrow' | 'next_week' | 'custom';
export const REMINDER_PRESETS = ['20m', '1h', '3h', 'tomorrow', 'next_week', 'custom'] as const satisfies readonly ReminderPreset[];

export const REMINDER_PRESET_LABELS: Record<ReminderPreset, string> = {
  '20m': 'Za 20 minut',
  '1h': 'Za godzinę',
  '3h': 'Za 3 godziny',
  tomorrow: 'Jutro o 9:00',
  next_week: 'W przyszłym tygodniu',
  custom: 'Wybierz datę i godzinę…',
};

/** Hour (local time) used by `tomorrow` and `next_week`. */
export const REMINDER_MORNING_HOUR = 9;

/**
 * Time a preset resolves to, in the LOCAL time zone of the JS runtime (call it in the client and
 * send the resulting ISO string as `remindAt`). `next_week` = next Monday 9:00 (a week from today's
 * Monday when today is Monday). Returns null for `custom`.
 */
export function reminderPresetTime(preset: ReminderPreset, now: Date = new Date()): Date | null {
  const d = new Date(now.getTime());
  switch (preset) {
    case '20m':
      return new Date(now.getTime() + 20 * 60_000);
    case '1h':
      return new Date(now.getTime() + 3_600_000);
    case '3h':
      return new Date(now.getTime() + 3 * 3_600_000);
    case 'tomorrow':
      d.setDate(d.getDate() + 1);
      d.setHours(REMINDER_MORNING_HOUR, 0, 0, 0);
      return d;
    case 'next_week': {
      const day = d.getDay(); // 0 = Sunday
      const untilMonday = day === 0 ? 1 : 8 - day;
      d.setDate(d.getDate() + untilMonday);
      d.setHours(REMINDER_MORNING_HOUR, 0, 0, 0);
      return d;
    }
    case 'custom':
      return null;
  }
}

const isoDate = z.string().datetime({ offset: true });

export const reminderTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), channelId: z.string().uuid(), messageId: z.string().uuid(), threadId: z.string().uuid().nullable().default(null) }),
  z.object({ kind: z.literal('note') }),
]);

/** POST /api/<owner module>/reminders */
export const createReminderBodySchema = z
  .object({
    target: reminderTargetSchema,
    note: z.string().trim().max(2000).default(''),
    remindAt: isoDate,
  })
  .refine((v) => v.target.kind !== 'note' || v.note.length > 0, { message: 'Notatka nie może być pusta', path: ['note'] });
export type CreateReminderBody = z.input<typeof createReminderBodySchema>;

/** POST /api/<owner module>/reminders/:id/snooze */
export const snoozeReminderBodySchema = z.object({ remindAt: isoDate });
export type SnoozeReminderBody = z.infer<typeof snoozeReminderBodySchema>;

export const updateReminderBodySchema = z.object({
  note: z.string().trim().max(2000).optional(),
  remindAt: isoDate.optional(),
  status: z.enum(['pending', 'done']).optional(),
});
export type UpdateReminderBody = z.infer<typeof updateReminderBodySchema>;

/**
 * Reminders API for other modules (`ctx.services.optional('chat')?.reminders`), e.g. the
 * dashboard inbox. Reminders are private: every call is scoped to the owner.
 */
export interface ChatRemindersService {
  list(input: { userId: Id; orgId: Id; status?: ReminderStatus[]; limit?: number; before?: IsoDate | null }): Promise<Reminder[]>;
  /** fired and not handled yet (newest first) + the next pending time */
  due(input: { userId: Id; orgId: Id; limit?: number }): Promise<{ due: number; next: IsoDate | null; items: Reminder[] }>;
  get(userId: Id, reminderId: Id): Promise<Reminder | null>;
  create(input: { userId: Id; orgId: Id; target: ReminderTarget; note?: string; remindAt: IsoDate | Date; timeZone?: string | null }): Promise<Reminder>;
  snooze(userId: Id, reminderId: Id, remindAt: IsoDate | Date): Promise<Reminder>;
  complete(userId: Id, reminderId: Id): Promise<Reminder>;
  remove(userId: Id, reminderId: Id): Promise<void>;
}
