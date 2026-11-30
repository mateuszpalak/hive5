import { computeChannelExpiry, MAX_CHANNEL_TTL_DAYS, MIN_CHANNEL_TTL_DAYS } from '@hive/contracts';
import { chatMessages } from './messages';
import type { ChannelSummary } from './types';

const { t } = chatMessages;

/** Temporary channels (PLAN §15.1 p.5): countdown labels and local bookkeeping. */

export const TTL_CHOICES = [1, 3, 7, 14, 30] as const;

export function daysLabel(days: number): string {
  return t('days', { count: days });
}

/** "after 7 days without activity" */
export function afterDaysLabel(days: number): string {
  return t('afterDays', { count: days });
}

export function clampTtl(v: number): number {
  if (!Number.isFinite(v)) return MIN_CHANNEL_TTL_DAYS;
  return Math.min(MAX_CHANNEL_TTL_DAYS, Math.max(MIN_CHANNEL_TTL_DAYS, Math.round(v)));
}

export interface TtlCountdown {
  /** header text, e.g. "Archived in 3 days" */
  label: string;
  /** less than a day left */
  urgent: boolean;
}

/** Countdown of an active temporary channel (null = not temporary / archived). */
export function ttlCountdown(channel: Pick<ChannelSummary, 'expiresAt' | 'archivedAt' | 'ttlDays'>, now: Date = new Date()): TtlCountdown | null {
  if (channel.archivedAt || channel.ttlDays == null || !channel.expiresAt) return null;
  const ms = new Date(channel.expiresAt).getTime() - now.getTime();
  if (ms <= 60_000) return { label: t('ttl.soon'), urgent: true };
  const hours = ms / 3_600_000;
  if (hours < 1) return { label: t('ttl.minutes', { count: Math.max(1, Math.round(ms / 60_000)) }), urgent: true };
  if (hours < 24) return { label: t('ttl.hours', { count: Math.round(hours) }), urgent: true };
  return { label: t('ttl.days', { days: daysLabel(Math.ceil(hours / 24 - 0.01)) }), urgent: false };
}

/** A message landed in a temporary channel: the countdown starts again (mirrors the server). */
export function bumpActivity<T extends Pick<ChannelSummary, 'ttlDays' | 'archivedAt' | 'lastActivityAt' | 'expiresAt'>>(channel: T, at: string): T {
  if (channel.ttlDays == null || channel.archivedAt) return channel;
  if (channel.lastActivityAt && channel.lastActivityAt >= at) return channel;
  return { ...channel, lastActivityAt: at, expiresAt: computeChannelExpiry(at, channel.ttlDays) };
}
