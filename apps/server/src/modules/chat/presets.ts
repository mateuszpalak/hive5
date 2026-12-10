import { REMINDER_MORNING_HOUR, type ReminderPreset } from '@hive/contracts';

export const DEFAULT_REMINDER_TIME_ZONE = 'Europe/Warsaw';

export function isValidTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function wallClock(at: Date, timeZone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const p of formatter(timeZone).formatToParts(at)) parts[p.type] = p.value;
  return {
    year: Number(parts['year']),
    month: Number(parts['month']),
    day: Number(parts['day']),
    hour: Number(parts['hour']) % 24,
    minute: Number(parts['minute']),
    second: Number(parts['second']),
    weekday: WEEKDAYS[parts['weekday'] ?? 'Sun'] ?? 0,
  };
}

function zoneOffset(at: Date, timeZone: string): number {
  const w = wallClock(at, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

export function zonedTime(timeZone: string, year: number, month: number, day: number, hour = 0, minute = 0): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - zoneOffset(new Date(guess), timeZone);
  const offset = zoneOffset(new Date(t), timeZone);
  if (guess - t !== offset) t = guess - offset;
  return new Date(t);
}

function addDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function resolveReminderPreset(preset: ReminderPreset, now: Date = new Date(), timeZone: string = DEFAULT_REMINDER_TIME_ZONE): Date | null {
  const tz = isValidTimeZone(timeZone) ? timeZone : DEFAULT_REMINDER_TIME_ZONE;
  switch (preset) {
    case '20m':
      return new Date(now.getTime() + 20 * 60_000);
    case '1h':
      return new Date(now.getTime() + 3_600_000);
    case '3h':
      return new Date(now.getTime() + 3 * 3_600_000);
    case 'tomorrow': {
      const w = wallClock(now, tz);
      const d = addDays(w.year, w.month, w.day, 1);
      return zonedTime(tz, d.year, d.month, d.day, REMINDER_MORNING_HOUR, 0);
    }
    case 'next_week': {
      const w = wallClock(now, tz);
      const untilMonday = w.weekday === 0 ? 1 : 8 - w.weekday;
      const d = addDays(w.year, w.month, w.day, untilMonday);
      return zonedTime(tz, d.year, d.month, d.day, REMINDER_MORNING_HOUR, 0);
    }
    case 'custom':
      return null;
  }
}
