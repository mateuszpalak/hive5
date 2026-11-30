import type { OrgRole, User } from '@hive/contracts';
import { personStatus, statusLabel } from '@/ui/status-line';
import { dateTimeFormat, formatDateParts, lazyRecord } from '@/lib/i18n';
import { profileMessages } from './messages';

export const ORG_ROLE_LABEL: Readonly<Record<OrgRole, string>> = lazyRecord(['owner', 'admin', 'member'], (r) => profileMessages.t(`role.${r}`));

/** the browser's own zone, e.g. Europe/Warsaw */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** IANA zones this browser knows (a short fallback list on old engines) */
export function timeZones(): string[] {
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  const list = supported ? supported('timeZone') : ['Europe/Warsaw', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo'];
  return list.includes('UTC') ? list : ['UTC', ...list];
}

/** "14:05" in `timeZone` (null when the zone is unknown) */
export function timeIn(timeZone: string, now = new Date()): string | null {
  try {
    return dateTimeFormat({ timeZone, hour: '2-digit', minute: '2-digit' }).format(now);
  } catch {
    return null;
  }
}

/** UTC offset of `timeZone` in minutes at `now` */
export function offsetMinutes(timeZone: string, now = new Date()): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(now);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    return Math.round((asUtc - Math.floor(now.getTime() / 60_000) * 60_000) / 60_000);
  } catch {
    return null;
  }
}

/** "UTC+1", "UTC−5:30" */
export function offsetLabel(minutes: number): string {
  const sign = minutes < 0 ? '−' : '+';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** "Europe/Warsaw" → "Warsaw (Europe)" style label for pickers: city first, with the offset */
export function timeZoneLabel(timeZone: string, now = new Date()): string {
  const off = offsetMinutes(timeZone, now);
  const parts = timeZone.split('/');
  const city = (parts.at(-1) ?? timeZone).replace(/_/g, ' ');
  const region = parts.length > 1 ? parts.slice(0, -1).join('/').replace(/_/g, ' ') : '';
  return `${city}${region ? ` · ${region}` : ''}${off === null ? '' : ` (${offsetLabel(off)})`}`;
}

/**
 * Local time of a person for the profile card: "14:05 u niej/niego" (at hers/his) is gendered in Polish, so the
 * copy says "14:05 czasu lokalnego" (local time) plus how far it is from mine ("2 godz. później", 2 h later).
 */
export function localTimeHint(timeZone: string | null | undefined, myZone = browserTimeZone(), now = new Date()): { time: string; diff: string | null } | null {
  if (!timeZone) return null;
  const time = timeIn(timeZone, now);
  if (!time) return null;
  const theirs = offsetMinutes(timeZone, now);
  const mine = offsetMinutes(myZone, now);
  if (theirs === null || mine === null || theirs === mine) return { time, diff: null };
  const d = theirs - mine;
  const abs = Math.abs(d);
  const { t } = profileMessages;
  const h = Math.floor(abs / 60);
  const amount = abs % 60 === 0 ? t('diffHours', { h }) : h ? t('diffHoursMin', { h, min: abs % 60 }) : t('diffMin', { min: abs % 60 });
  return { time, diff: d > 0 ? t('later', { amount }) : t('earlier', { amount }) };
}

/** the status line "🌴 On holiday · until Friday" (null when none or expired) */
export function statusLine(user: Pick<User, 'statusEmoji' | 'statusText' | 'statusExpiresAt'>, now: Date = new Date()): string | null {
  const s = personStatus(user, now);
  return s ? statusLabel(s, now) : null;
}

/** "Clear status": when a new status ends */
export type StatusExpiryChoice = 'keep' | 'never' | '30m' | '1h' | '4h' | 'today' | 'week' | 'custom';

export const STATUS_EXPIRY_LABEL: Readonly<Record<Exclude<StatusExpiryChoice, 'keep'>, string>> = lazyRecord(['never', '30m', '1h', '4h', 'today', 'week', 'custom'], (c) =>
  profileMessages.t(`expiry.${c}`),
);

/** end of the viewer's local day, stored as 23:59 (read back as "until the end of the day") */
function endOfDay(d: Date): Date {
  const e = new Date(d);
  e.setHours(23, 59, 0, 0);
  return e;
}

/**
 * The `statusExpiresAt` of a choice (ISO, null = never, undefined = keep / not valid yet).
 * `custom` is a `datetime-local` value in the viewer's zone.
 */
export function statusExpiry(choice: StatusExpiryChoice, custom: string, now: Date = new Date()): string | null | undefined {
  switch (choice) {
    case 'keep':
      return undefined;
    case 'never':
      return null;
    case '30m':
      return new Date(now.getTime() + 30 * 60_000).toISOString();
    case '1h':
      return new Date(now.getTime() + 60 * 60_000).toISOString();
    case '4h':
      return new Date(now.getTime() + 4 * 60 * 60_000).toISOString();
    case 'today':
      return endOfDay(now).toISOString();
    case 'week': {
      // Sunday evening of this week (Polish weeks end on Sunday)
      const sunday = new Date(now);
      sunday.setDate(now.getDate() + ((7 - now.getDay()) % 7));
      return endOfDay(sunday).toISOString();
    }
    case 'custom': {
      const t = custom ? new Date(custom) : null;
      return t && !Number.isNaN(t.getTime()) && t.getTime() > now.getTime() ? t.toISOString() : undefined;
    }
  }
}

/** `datetime-local` value (local time, minutes) of a Date */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "3 marca 2025" (Polish genitive month, reads after "od", since) */
export function memberSince(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return formatDateParts(d, { day: 'numeric', month: 'long', year: 'numeric' });
}
