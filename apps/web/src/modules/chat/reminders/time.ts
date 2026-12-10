import { REMINDER_PRESETS, reminderPresetTime, type ReminderPreset } from '@hive/contracts';
import { formatDateParts, formatTime } from '@/shell';
import type { ReminderWhen } from '../api';
import { chatReminderMessages } from './messages';

const { t: tr } = chatReminderMessages;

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
const hm = (d: Date) => formatTime(d, { hour: 'numeric', minute: '2-digit' });

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function formatRemindAt(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return tr('at.today', { time: hm(d) });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, tomorrow)) return tr('at.tomorrow', { time: hm(d) });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return tr('at.yesterday', { time: hm(d) });
  const withinWeek = Math.abs(d.getTime() - now.getTime()) < 6 * 86_400_000;
  const date = formatDateParts(d, {
    ...(withinWeek ? { weekday: 'short' } : {}),
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return tr('at.date', { date, time: hm(d) });
}

export function presetLabel(preset: QuickPreset, now: Date = new Date()): { label: string; hint: string } {
  const at = reminderPresetTime(preset, now)!;
  const hint = preset === '20m' || preset === '1h' || preset === '3h' ? hm(at) : formatDateParts(at, { weekday: 'short', day: 'numeric', month: 'short' });
  return { label: tr(`preset.${preset}`), hint };
}

export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(v: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function relativeTime(iso: string, now: Date = new Date()): string {
  const diff = new Date(iso).getTime() - now.getTime();
  const abs = Math.abs(diff);
  const min = Math.round(abs / 60_000);
  let text: string;
  if (min < 1) return tr('now');
  if (min < 60) text = tr('minutes', { count: min });
  else if (min < 48 * 60) text = tr('hours', { count: Math.round(min / 60) });
  else {
    const days = Math.round(min / 1440);
    text = tr('days', { count: days });
  }
  return diff > 0 ? tr('future', { time: text }) : tr('past', { time: text });
}
