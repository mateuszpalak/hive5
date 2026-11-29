/**
 * Remaining-limit levels (Claude usage windows: 5 h session, weekly …). The API reports how much of a
 * window is *used*; people care how much is *left*, so everything here works on the remaining share.
 *
 * Thresholds (remaining):
 * - `plenty`   > 50 %        green, nothing to plan around
 * - `low`      20 – 50 %     amber, plan bigger jobs around the reset
 * - `critical` < 20 %        red, the window is almost gone
 * - `unknown`  no reading    neutral track, „nieznane” — never shown as 0 % (unknown ≠ zero)
 */
export type LimitLevel = 'plenty' | 'low' | 'critical' | 'unknown';

export const LIMIT_THRESHOLDS = { plenty: 50, critical: 20 } as const;

/** 0..100 remaining (rounded) from a used percentage; null stays null. */
export function remainingPercent(usedPercent: number | null | undefined): number | null {
  if (usedPercent == null || !Number.isFinite(usedPercent)) return null;
  return Math.round(Math.min(100, Math.max(0, 100 - usedPercent)));
}

export function limitLevel(remaining: number | null): LimitLevel {
  if (remaining === null) return 'unknown';
  if (remaining > LIMIT_THRESHOLDS.plenty) return 'plenty';
  if (remaining >= LIMIT_THRESHOLDS.critical) return 'low';
  return 'critical';
}

export const LIMIT_LEVEL_LABEL: Record<LimitLevel, string> = {
  plenty: 'Wystarczy',
  low: 'Kończy się',
  critical: 'Prawie wyczerpany',
  unknown: 'Brak odczytu',
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** „odnowi się za 3 h 15 min” / „odnowi się za 2 dni 4 h”; empty when the reset time is unknown. */
export function formatRenewsIn(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = t - now;
  if (diff <= 0) return 'już się odnowił';
  if (diff < MIN) return 'odnowi się za chwilę';
  if (diff < HOUR) return `odnowi się za ${Math.ceil(diff / MIN)} min`;
  if (diff < DAY) {
    const mins = Math.round(diff / MIN);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `odnowi się za ${h} h ${m} min` : `odnowi się za ${h} h`;
  }
  const hours = Math.round(diff / HOUR);
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  const days = `${d} ${d === 1 ? 'dzień' : 'dni'}`;
  return h ? `odnowi się za ${days} ${h} h` : `odnowi się za ${days}`;
}

/** Absolute reset time: „dziś 17:30”, „pt 09:00”, „04.12 09:00” (more than 6 days away). */
export function formatRenewsAt(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  if (d.getTime() - now > 6 * DAY) return `${d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' })} ${time}`;
  if (new Date(now).toDateString() === d.toDateString()) return `dziś ${time}`;
  return `${d.toLocaleDateString('pl-PL', { weekday: 'short' })} ${time}`;
}
