import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export type ReminderTarget = { kind: 'message'; channelId: Id; messageId: Id; threadId: Id | null } | { kind: 'note' };

export type ReminderStatus = 'pending' | 'fired' | 'done' | 'cancelled';
export const REMINDER_STATUSES = ['pending', 'fired', 'done', 'cancelled'] as const satisfies readonly ReminderStatus[];

export interface Reminder {
  id: Id;
  orgId: Id;
  userId: Id;
  target: ReminderTarget;
  note: string;
  remindAt: IsoDate;
  status: ReminderStatus;
  snoozeCount: number;
  firedAt: IsoDate | null;
  completedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  preview?: ReminderMessagePreview | null;
}

export interface ReminderMessagePreview {
  channelName: string;
  authorName: string;
  excerpt: string;
  link: string;
}

export type ReminderPreset = '20m' | '1h' | '3h' | 'tomorrow' | 'next_week' | 'custom';
export const REMINDER_PRESETS = ['20m', '1h', '3h', 'tomorrow', 'next_week', 'custom'] as const satisfies readonly ReminderPreset[];

export const REMINDER_PRESET_LABELS: Record<ReminderPreset, string> = {
  '20m': 'In 20 minutes',
  '1h': 'In an hour',
  '3h': 'In 3 hours',
  tomorrow: 'Tomorrow at 9:00',
  next_week: 'Next week',
  custom: 'Pick a date and time…',
};

export const REMINDER_MORNING_HOUR = 9;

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
      const day = d.getDay();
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

export const createReminderBodySchema = z
  .object({
    target: reminderTargetSchema,
    note: z.string().trim().max(2000).default(''),
    remindAt: isoDate,
  })
  .refine((v) => v.target.kind !== 'note' || v.note.length > 0, { message: 'The note cannot be empty', path: ['note'] });
export type CreateReminderBody = z.input<typeof createReminderBodySchema>;

export const snoozeReminderBodySchema = z.object({ remindAt: isoDate });
export type SnoozeReminderBody = z.infer<typeof snoozeReminderBodySchema>;

export const updateReminderBodySchema = z.object({
  note: z.string().trim().max(2000).optional(),
  remindAt: isoDate.optional(),
  status: z.enum(['pending', 'done']).optional(),
});
export type UpdateReminderBody = z.infer<typeof updateReminderBodySchema>;

export interface ChatRemindersService {
  list(input: { userId: Id; orgId: Id; status?: ReminderStatus[]; limit?: number; before?: IsoDate | null }): Promise<Reminder[]>;
  due(input: { userId: Id; orgId: Id; limit?: number }): Promise<{ due: number; next: IsoDate | null; items: Reminder[] }>;
  get(userId: Id, reminderId: Id): Promise<Reminder | null>;
  create(input: { userId: Id; orgId: Id; target: ReminderTarget; note?: string; remindAt: IsoDate | Date; timeZone?: string | null }): Promise<Reminder>;
  snooze(userId: Id, reminderId: Id, remindAt: IsoDate | Date): Promise<Reminder>;
  complete(userId: Id, reminderId: Id): Promise<Reminder>;
  remove(userId: Id, reminderId: Id): Promise<void>;
}
