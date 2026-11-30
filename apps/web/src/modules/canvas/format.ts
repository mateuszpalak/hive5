import { formatDateParts, formatNumber, formatRelative } from '@/shell';
import { canvasMessages } from './messages';
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];

export function timeAgo(iso: string, now = Date.now()): string {
  const diff = (Date.parse(iso) - now) / 1000;
  for (const [unit, sec] of UNITS) if (Math.abs(diff) >= sec) return formatRelative(Math.round(diff / sec), unit);
  return canvasMessages.t('justNow');
}

export function formatDateTime(iso: string): string {
  return formatDateParts(iso, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${formatNumber(bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
}

/** "1 conflict" / "2 conflicts" (Polish: 1 konflikt, 2 konflikty, 5 konfliktów) */
export function pluralConflicts(n: number): string {
  return canvasMessages.t('conflicts', { count: n });
}
