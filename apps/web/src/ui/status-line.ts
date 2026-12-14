import { formatDateParts, formatTime } from '@/lib/i18n';
import { uiMessages } from './messages';
import { activeAgentStatus, activeStatus, type AgentStatusLine, type IsoDate, type StatusParts } from '@hive/contracts';

export interface ShownStatus {
  emoji: string | null;
  text: string;
  expiresAt: IsoDate | null;
}

export function personStatus(user: StatusParts | null | undefined, now: Date = new Date()): ShownStatus | null {
  const status = activeStatus(user, now);
  return status?.text.trim() ? { ...status, emoji: null } : null;
}

export function agentStatus(agent: { statusLine?: AgentStatusLine | null } | null | undefined, now: Date = new Date()): ShownStatus | null {
  const line = activeAgentStatus(agent?.statusLine, now);
  return line ? { emoji: line.emoji, text: line.text, expiresAt: line.expiresAt } : null;
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function statusUntil(expiresAt: IsoDate | null | undefined, now: Date = new Date()): string | null {
  if (!expiresAt) return null;
  const end = new Date(expiresAt);
  if (Number.isNaN(end.getTime())) return null;
  const { t } = uiMessages;
  const time = formatTime(end);
  const endOfDay = end.getHours() === 23 && end.getMinutes() === 59;
  if (sameDay(end, now)) return endOfDay ? t('until.endOfDay') : t('until.time', { time });
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(end, tomorrow)) return endOfDay ? t('until.endOfTomorrow') : t('until.tomorrow', { time });
  const days = (end.getTime() - now.getTime()) / 86_400_000;
  if (days < 6) {
    const day = t(`weekday.${end.getDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6}`);
    return endOfDay ? t('until.weekday', { day }) : t('until.weekdayTime', { day, time });
  }
  return t('until.date', { date: formatDateParts(end, { day: 'numeric', month: 'long' }) });
}

export function statusLabel(s: ShownStatus, now: Date = new Date()): string {
  const until = statusUntil(s.expiresAt, now);
  return [[s.emoji, s.text].filter(Boolean).join(' '), until].filter(Boolean).join(' · ');
}
