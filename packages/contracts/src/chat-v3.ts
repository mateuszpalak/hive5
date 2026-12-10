import { z } from 'zod';
import type { Channel, ChannelKind, ChannelNotificationLevel } from './chat.ts';
import type { Id, IsoDate } from './primitives.ts';

export const DEFAULT_CHANNEL_TTL_DAYS = 7;
export const MIN_CHANNEL_TTL_DAYS = 1;
export const MAX_CHANNEL_TTL_DAYS = 365;

export type ChannelState = 'active' | 'archived';

export function channelState(channel: Pick<Channel, 'archivedAt'>): ChannelState {
  return channel.archivedAt ? 'archived' : 'active';
}

export function isChannelReadOnly(channel: Pick<Channel, 'archivedAt'>): boolean {
  return channelState(channel) === 'archived';
}

export function computeChannelExpiry(lastActivityAt: IsoDate | Date, ttlDays: number | null | undefined): IsoDate | null {
  if (ttlDays === null || ttlDays === undefined) return null;
  const from = typeof lastActivityAt === 'string' ? new Date(lastActivityAt) : lastActivityAt;
  return new Date(from.getTime() + ttlDays * 86_400_000).toISOString();
}

export function channelDaysLeft(expiresAt: IsoDate | null | undefined, now: Date = new Date()): number | null {
  if (!expiresAt) return null;
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 86_400_000));
}

export const channelTtlBodySchema = z.object({
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).nullable(),
});
export type ChannelTtlBody = z.infer<typeof channelTtlBodySchema>;

export const extendChannelBodySchema = z.object({
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).optional(),
});
export type ExtendChannelBody = z.infer<typeof extendChannelBodySchema>;

export const CHANNEL_NOTIFICATION_LEVEL_LABELS: Record<ChannelNotificationLevel, string> = {
  all: 'All messages',
  mentions: 'Mentions only',
  none: 'Muted',
};

export function defaultNotificationLevel(kind: ChannelKind): ChannelNotificationLevel {
  return kind === 'dm' || kind === 'group_dm' ? 'all' : 'mentions';
}

export type ThreadSubscriptionState = 'following' | 'muted' | 'none';
export const THREAD_SUBSCRIPTION_STATES = ['following', 'muted', 'none'] as const satisfies readonly ThreadSubscriptionState[];

export interface ThreadSubscription {
  channelId: Id;
  threadId: Id;
  userId: Id;
  state: ThreadSubscriptionState;
  updatedAt: IsoDate;
}

export const channelNotificationBodySchema = z.object({ level: z.enum(['all', 'mentions', 'none']) });
export const threadSubscriptionBodySchema = z.object({ state: z.enum(['following', 'muted', 'none']) });

export const threadReplyOptionsSchema = z.object({
  alsoSendToChannel: z.boolean().default(false),
});
export type ThreadReplyOptions = z.input<typeof threadReplyOptionsSchema>;

export interface NotifyInput {
  channelKind: ChannelKind;
  level?: ChannelNotificationLevel;
  mentioned: boolean;
  isThreadReply: boolean;
  threadState?: ThreadSubscriptionState;
  isAuthor?: boolean;
}

export function shouldNotify(input: NotifyInput): boolean {
  if (input.isAuthor) return false;
  const level = input.level ?? defaultNotificationLevel(input.channelKind);
  if (level === 'none') return false;
  if (input.mentioned) return true;
  if (input.isThreadReply) {
    if (input.threadState === 'muted') return false;
    return input.threadState === 'following' || level === 'all';
  }
  return level === 'all';
}

export const NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS = 2 * 60_000;
export function shouldSendNativeNotification(opts: { activeElsewhere: boolean; thisDeviceFocused: boolean }): boolean {
  return !opts.activeElsewhere && !opts.thisDeviceFocused;
}

export type OwnerChatCommand = 'stop' | 'reset' | 'off';
export const OWNER_CHAT_COMMANDS = ['stop', 'reset', 'off'] as const satisfies readonly OwnerChatCommand[];

export const OWNER_CHAT_COMMAND_LABELS: Record<OwnerChatCommand, string> = {
  stop: 'Stop the current run',
  reset: 'Start a new session',
  off: 'Turn the agent off',
};

export function parseOwnerCommand(body: string): OwnerChatCommand | null {
  const text = body
    .trim()
    .replace(/^(?:(?:<@[^>\s]+>|@\[[^\]]*\]\([^)]*\)|@[\w.-]+)\s*)+/u, '')
    .trim()
    .toLowerCase();
  const m = /^!(stop|reset|off)$/.exec(text);
  return m ? (m[1] as OwnerChatCommand) : null;
}
