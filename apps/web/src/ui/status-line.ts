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
  const time = new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit' }).format(end);
  // "do końca dnia" (until the end of the day) is stored as 23:59: read it as the day, not as a minute before midnight
  const endOfDay = end.getHours() === 23 && end.getMinutes() === 59;
  if (sameDay(end, now)) return endOfDay ? 'do końca dnia' : `do ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (sameDay(end, tomorrow)) return endOfDay ? 'do końca jutra' : `do jutra, ${time}`;
  const days = (end.getTime() - now.getTime()) / 86_400_000;
  if (days < 6) {
    // genitive weekday reads after "do": "do piątku"
    const day = WEEKDAY_GENITIVE[end.getDay()]!;
    return endOfDay ? `do ${day}` : `do ${day}, ${time}`;
  }
  return `do ${new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'long' }).format(end)}`;
}

const WEEKDAY_GENITIVE = ['niedzieli', 'poniedziałku', 'wtorku', 'środy', 'czwartku', 'piątku', 'soboty'];

/** "🌴 On holiday · until Friday": tooltips and screen readers */
export function statusLabel(s: ShownStatus, now: Date = new Date()): string {
  const until = statusUntil(s.expiresAt, now);
  return [[s.emoji, s.text].filter(Boolean).join(' '), until].filter(Boolean).join(' · ');
}
