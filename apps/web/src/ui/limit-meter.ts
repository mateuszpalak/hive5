import { formatDateParts, formatTime, lazyRecord } from '@/lib/i18n';
import { uiMessages } from './messages';

export type LimitLevel = 'plenty' | 'low' | 'critical' | 'unknown';

export const LIMIT_THRESHOLDS = { plenty: 50, critical: 20 } as const;

export function remainingPercent(usedPercent: number | null | undefined): number | null {
  if (usedPercent == null || !Number.isFinite(usedPercent)) return null;
  return Math.round(Math.min(100, Math.max(0, 100 - usedPercent)));
}

export function currentUsedPercent(usedPercent: number | null | undefined, resetsAt: string | null | undefined, now = Date.now()): number | null {
  if (usedPercent == null || !Number.isFinite(usedPercent)) return null;
  const resetAt = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  return Number.isFinite(resetAt) && resetAt <= now ? 0 : usedPercent;
}

export function limitLevel(remaining: number | null): LimitLevel {
  if (remaining === null) return 'unknown';
  if (remaining > LIMIT_THRESHOLDS.plenty) return 'plenty';
  if (remaining >= LIMIT_THRESHOLDS.critical) return 'low';
  return 'critical';
}

export const LIMIT_LEVEL_LABEL: Readonly<Record<LimitLevel, string>> = lazyRecord(['plenty', 'low', 'critical', 'unknown'], (l) => uiMessages.t(`limit.level.${l}`));

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function formatRenewsIn(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = t - now;
  const tr = uiMessages.t;
  if (diff <= 0) return tr('limit.renewed');
  if (diff < MIN) return tr('limit.renewsSoon');
  if (diff < HOUR) return tr('limit.renewsMin', { min: Math.ceil(diff / MIN) });
  if (diff < DAY) {
    const mins = Math.round(diff / MIN);
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? tr('limit.renewsHMin', { h, min: m }) : tr('limit.renewsH', { h });
  }
  const hours = Math.round(diff / HOUR);
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  const days = tr('limit.days', { count: d });
  return h ? tr('limit.renewsDaysH', { days, h }) : tr('limit.renewsDays', { days });
}

export function formatRenewsAt(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = formatTime(d);
  if (d.getTime() - now > 6 * DAY) return `${formatDateParts(d, { day: '2-digit', month: '2-digit' })} ${time}`;
  if (new Date(now).toDateString() === d.toDateString()) return uiMessages.t('limit.today', { time });
  return `${formatDateParts(d, { weekday: 'short' })} ${time}`;
}
