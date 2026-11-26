import { REMINDER_MORNING_HOUR, type ReminderPreset } from '@hive/contracts';

/**
 * Time-zone aware resolution of the „Przypomnij mi później” presets (PLAN §15.1 p.2) on the
 * server. The contracts' `reminderPresetTime` works in the local zone of the JS runtime (fine in
 * the browser); the server resolves presets in the person's IANA zone instead, so „jutro 9:00”
 * means 9:00 where the person lives, also across DST changes.
 */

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
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday */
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

/** Wall-clock parts of an instant in a zone. */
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

/** Offset (ms) of the zone at an instant: wall clock − UTC. */
function zoneOffset(at: Date, timeZone: string): number {
  const w = wallClock(at, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * The instant at which the wall clock in `timeZone` shows the given local date and time. In a
 * DST gap (the time does not exist) the result is shifted forward by the gap; in an overlap the
 * earlier instant wins.
 */
export function zonedTime(timeZone: string, year: number, month: number, day: number, hour = 0, minute = 0): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - zoneOffset(new Date(guess), timeZone);
  // the offset at the candidate may differ (DST change between the guess and the candidate)
  const offset = zoneOffset(new Date(t), timeZone);
  if (guess - t !== offset) t = guess - offset;
  return new Date(t);
}

/** Add calendar days to a Y-M-D (pure date arithmetic, no zone). */
function addDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * When a preset fires for someone in `timeZone`:
 * - 20m / 1h / 3h — relative to now
 * - tomorrow      — tomorrow 9:00 local time
 * - next_week     — next Monday 9:00 local time (a week ahead when today is Monday)
 * Returns null for `custom`.
 */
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
