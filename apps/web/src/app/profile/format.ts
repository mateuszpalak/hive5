import type { OrgRole, User } from '@hive/contracts';

export const ORG_ROLE_LABEL: Record<OrgRole, string> = { owner: 'Właściciel', admin: 'Administrator', member: 'Członek' };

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

/** „14:05” in `timeZone` (null when the zone is unknown) */
export function timeIn(timeZone: string, now = new Date()): string | null {
  try {
    return new Intl.DateTimeFormat('pl-PL', { timeZone, hour: '2-digit', minute: '2-digit' }).format(now);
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

/** „UTC+1”, „UTC−5:30” */
export function offsetLabel(minutes: number): string {
  const sign = minutes < 0 ? '−' : '+';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** „Europe/Warsaw” → „Warsaw (Europe)” style label for pickers: city first, with the offset */
export function timeZoneLabel(timeZone: string, now = new Date()): string {
  const off = offsetMinutes(timeZone, now);
  const parts = timeZone.split('/');
  const city = (parts.at(-1) ?? timeZone).replace(/_/g, ' ');
  const region = parts.length > 1 ? parts.slice(0, -1).join('/').replace(/_/g, ' ') : '';
  return `${city}${region ? ` · ${region}` : ''}${off === null ? '' : ` (${offsetLabel(off)})`}`;
}

/**
 * Local time of a person for the profile card: „14:05 u niej/niego” is gendered in Polish, so the
 * copy says „14:05 czasu lokalnego” plus how far it is from mine („2 godz. później”).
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
  const amount = abs % 60 === 0 ? `${abs / 60} godz.` : `${Math.floor(abs / 60) ? `${Math.floor(abs / 60)} godz. ` : ''}${abs % 60} min`;
  return { time, diff: `${amount} ${d > 0 ? 'później' : 'wcześniej'} niż u Ciebie` };
}

/** the status line „🌴 Na urlopie do piątku” (null when none) */
export function statusLine(user: Pick<User, 'statusEmoji' | 'statusText'>): string | null {
  const text = [user.statusEmoji, user.statusText].filter(Boolean).join(' ').trim();
  return text || null;
}

/** „3 marca 2025” (genitive month, reads after „od”) */
export function memberSince(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' }).format(d);
}
