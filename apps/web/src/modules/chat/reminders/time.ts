import { REMINDER_PRESET_LABELS, REMINDER_PRESETS, reminderPresetTime, type ReminderPreset } from '@hive/contracts';
import type { ReminderWhen } from '../api';

/**
 * Time helpers of "Remind me later" (PLAN §15.1 p.2). Presets are sent to the server with
 * the person's IANA zone and resolved there; the labels below preview the same time locally.
 */

export function userTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Warsaw';
  } catch {
    return 'Europe/Warsaw';
  }
}

export type QuickPreset = Exclude<ReminderPreset, 'custom'>;
export const QUICK_PRESETS = REMINDER_PRESETS.filter((p): p is QuickPreset => p !== 'custom');

export function presetWhen(preset: QuickPreset, timeZone: string = userTimeZone()): ReminderWhen {
  return { preset, timeZone };
}

const pad = (n: number) => String(n).padStart(2, '0');
const hm = (d: Date) => `${d.getHours()}:${pad(d.getMinutes())}`;

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Polish labels: "dziś 14:30", "jutro 9:00", "pon. 30 lis 9:00", "30 lis 2027 9:00" */
export function formatRemindAt(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return `dziś ${hm(d)}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, tomorrow)) return `jutro ${hm(d)}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return `wczoraj ${hm(d)}`;
  const withinWeek = Math.abs(d.getTime() - now.getTime()) < 6 * 86_400_000;
  const date = d.toLocaleDateString('pl-PL', {
    ...(withinWeek ? { weekday: 'short' } : {}),
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return `${date} ${hm(d)}`;
}

/** Menu label with the resolved time, e.g. "Tomorrow at 9:00 · Fri 27 Nov". */
export function presetLabel(preset: QuickPreset, now: Date = new Date()): { label: string; hint: string } {
  const at = reminderPresetTime(preset, now)!;
  const hint = preset === '20m' || preset === '1h' || preset === '3h' ? hm(at) : at.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
  return { label: REMINDER_PRESET_LABELS[preset], hint };
}

/** `<input type="datetime-local">` value for a Date (local time). */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Parse a datetime-local value (local time) → ISO; null when empty / invalid. */
export function fromLocalInput(v: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Polish labels: "za 5 min", "za 2 godz.", "za 3 dni", "5 min temu" (in 5 min, in 2 h, in 3 days, 5 min ago) */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const diff = new Date(iso).getTime() - now.getTime();
  const abs = Math.abs(diff);
  const min = Math.round(abs / 60_000);
  let text: string;
  if (min < 1) return 'teraz';
  if (min < 60) text = `${min} min`;
  else if (min < 48 * 60) text = `${Math.round(min / 60)} godz.`;
  else {
    const days = Math.round(min / 1440);
    text = days === 1 ? '1 dzień' : `${days} dni`;
  }
  return diff > 0 ? `za ${text}` : `${text} temu`;
}
