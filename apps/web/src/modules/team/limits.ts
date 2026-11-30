import type { ProviderLimitWindow, TeamMemberLimits } from '@hive/contracts';
import { limitLevel, remainingPercent, type BadgeTone } from '@/ui';
import { teamMessages } from './messages';

const ORDER = ['five_hour', 'seven_day'];

/**
 * The usage windows of one member as the API exposes them to this viewer: every window of the last
 * reading (5 h, week, per-model weeks…), 5 h and week first. Without a reading the 5 h and weekly
 * windows still show, as unknown ("unknown"), never as 0 %.
 */
export function memberWindows(m: Pick<TeamMemberLimits, 'limits' | 'fiveHour' | 'sevenDay'>): ProviderLimitWindow[] {
  const read = m.limits?.windows ?? [];
  if (read.length) return [...read].sort((a, b) => rank(a.id) - rank(b.id));
  return [
    { id: 'five_hour', label: teamMessages.t('window.fiveHour'), usedPercent: m.fiveHour?.usedPercent ?? null, resetsAt: m.fiveHour?.resetsAt ?? null },
    { id: 'seven_day', label: teamMessages.t('window.sevenDay'), usedPercent: m.sevenDay?.usedPercent ?? null, resetsAt: m.sevenDay?.resetsAt ?? null },
  ];
}

function rank(id: string): number {
  const i = ORDER.indexOf(id);
  return i === -1 ? ORDER.length : i;
}

export interface LimitState {
  label: string;
  tone: BadgeTone;
}

/** One chip for the member's worst window: exhausted / almost exhausted (`warning`), or no reading at all. */
export function memberLimitState(windows: ProviderLimitWindow[]): LimitState | null {
  const left = windows.map((w) => remainingPercent(w.usedPercent));
  if (left.some((l) => l === 0)) return { label: teamMessages.t('limit.exhausted'), tone: 'warning' };
  if (left.some((l) => limitLevel(l) === 'critical')) return { label: teamMessages.t('limit.almost'), tone: 'warning' };
  if (left.every((l) => l === null)) return { label: teamMessages.t('limit.unknown'), tone: 'neutral' };
  return null;
}
