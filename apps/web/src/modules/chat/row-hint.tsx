import type { IsoDate } from '@hive/contracts';
import { formatDateParts } from '@/shell';
import { dayKey, timeLabel } from './format';
import { chatSidebarMessages } from './sidebar.messages';
import type { DirectoryAgent } from './types';

const { t } = chatSidebarMessages;

const NEW_AGENT_DAYS = 7;
const DAY_AND_MONTH_DAYS = 180;
const DAY_MS = 86_400_000;

export type RowHint = { kind: 'waiting' | 'working' | 'new' } | { kind: 'time'; at: IsoDate };

function isNewAgent(agent: DirectoryAgent, now: Date): boolean {
  return !!agent.createdAt && now.getTime() - new Date(agent.createdAt).getTime() < NEW_AGENT_DAYS * DAY_MS;
}

export function rowHint(agent: DirectoryAgent | null | undefined, lastMessageAt: IsoDate | null | undefined, now: Date = new Date()): RowHint | null {
  if (agent?.status === 'blocked') return { kind: 'waiting' };
  if (agent?.status === 'working') return { kind: 'working' };
  if (lastMessageAt) return { kind: 'time', at: lastMessageAt };
  return agent && isNewAgent(agent, now) ? { kind: 'new' } : null;
}

export function shortWhen(iso: IsoDate, now: Date = new Date()): string {
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return timeLabel(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (key === dayKey(yesterday.toISOString())) return t('hint.yesterday');
  const recent = now.getTime() - new Date(iso).getTime() < DAY_AND_MONTH_DAYS * DAY_MS;
  return formatDateParts(iso, recent ? { day: 'numeric', month: 'short' } : { month: 'short', year: 'numeric' });
}

export function hintText(hint: RowHint): string {
  if (hint.kind === 'time') return shortWhen(hint.at);
  return t(`state.${hint.kind}`);
}

export function RowHintMark({ hint }: { hint: RowHint }) {
  return (
    <span
      data-row-hint={hint.kind}
      className={hint.kind === 'waiting' ? 'rounded-xs bg-waiting px-1.5 py-px text-xs font-medium text-on-waiting' : 'text-xs whitespace-nowrap text-subtle tabular-nums'}
    >
      {hintText(hint)}
    </span>
  );
}
