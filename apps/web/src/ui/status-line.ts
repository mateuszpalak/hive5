import { formatDateParts, formatTime } from '@/lib/i18n';
import { uiMessages } from './messages';
import { activeAgentStatus, activeStatus, type AgentStatusLine, type IsoDate, type StatusParts } from '@hive/contracts';

/** a status ready to show (F11): a person's profile status or an agent's `set_status` line */
export interface ShownStatus {
  emoji: string | null;
  text: string;
  expiresAt: IsoDate | null;
}

export function personStatus(user: StatusParts | null | undefined, now: Date = new Date()): ShownStatus | null {
  return activeStatus(user, now);
}

export function agentStatus(agent: { statusLine?: AgentStatusLine | null } | null | undefined, now: Date = new Date()): ShownStatus | null {
  const line = activeAgentStatus(agent?.statusLine, now);
  return line ? { emoji: line.emoji, text: line.text, expiresAt: line.expiresAt } : null;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * When a status ends, in the viewer's time (Polish labels): "do 17:00", "do jutra, 9:00", "do piątku, 12:00",
 * "do 3 grudnia" (until 17:00, until tomorrow, until Friday, until 3 December). Null when it has no expiry.
 */
export function statusUntil(expiresAt: IsoDate | null | undefined, now: Date = new Date()): string | null {
  if (!expiresAt) return null;
  const end = new Date(expiresAt);
  if (Number.isNaN(end.getTime())) return null;
  const { t } = uiMessages;
  const time = formatTime(end);
  // "do końca dnia" (until the end of the day) is stored as 23:59: read it as the day, not as a minute before midnight
  const endOfDay = end.getHours() === 23 && end.getMinutes() === 59;
  if (sameDay(end, now)) return endOfDay ? t('until.endOfDay') : t('until.time', { time });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(end, tomorrow)) return endOfDay ? t('until.endOfTomorrow') : t('until.tomorrow', { time });
  const days = (end.getTime() - now.getTime()) / 86_400_000;
  if (days < 6) {
    // Polish uses the genitive weekday after "do": "do piątku"
    const day = t(`weekday.${end.getDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6}`);
    return endOfDay ? t('until.weekday', { day }) : t('until.weekdayTime', { day, time });
  }
  return t('until.date', { date: formatDateParts(end, { day: 'numeric', month: 'long' }) });
}

/** "🌴 On holiday · until Friday": tooltips and screen readers */
export function statusLabel(s: ShownStatus, now: Date = new Date()): string {
  const until = statusUntil(s.expiresAt, now);
  return [[s.emoji, s.text].filter(Boolean).join(' '), until].filter(Boolean).join(' · ');
}
