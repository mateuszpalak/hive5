import { z } from 'zod';
import type { Channel, ChannelKind, ChannelNotificationLevel, Id, IsoDate } from './domain.ts';

/**
 * Chat additions of v3 (PLAN §15.1 p.5 temporary channels, p.6 quiet notifications).
 * Shared helpers are pure so the server (who to notify), the web (badges, header countdown) and
 * the tests agree on the rules.
 */

// ---------------------------------------------------------------------------------------------
// Temporary channels (TTL) and archive state
// ---------------------------------------------------------------------------------------------

export const DEFAULT_CHANNEL_TTL_DAYS = 7;
export const MIN_CHANNEL_TTL_DAYS = 1;
export const MAX_CHANNEL_TTL_DAYS = 365;

export type ChannelState = 'active' | 'archived';

export function channelState(channel: Pick<Channel, 'archivedAt'>): ChannelState {
  return channel.archivedAt ? 'archived' : 'active';
}

/** Archived channels are read-only (still searchable). */
export function isChannelReadOnly(channel: Pick<Channel, 'archivedAt'>): boolean {
  return channelState(channel) === 'archived';
}

/** When a channel with `ttlDays` expires, counting from the last activity (null = never). */
export function computeChannelExpiry(lastActivityAt: IsoDate | Date, ttlDays: number | null | undefined): IsoDate | null {
  if (ttlDays === null || ttlDays === undefined) return null;
  const from = typeof lastActivityAt === 'string' ? new Date(lastActivityAt) : lastActivityAt;
  return new Date(from.getTime() + ttlDays * 86_400_000).toISOString();
}

/** Whole days left until `expiresAt` (0 = expires today / overdue, null = never). */
export function channelDaysLeft(expiresAt: IsoDate | null | undefined, now: Date = new Date()): number | null {
  if (!expiresAt) return null;
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 86_400_000));
}

export const channelTtlBodySchema = z.object({
  /** null = make the channel permanent */
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).nullable(),
});
export type ChannelTtlBody = z.infer<typeof channelTtlBodySchema>;

/** POST …/channels/:id/extend — restart the TTL from now (optionally with a new length). */
export const extendChannelBodySchema = z.object({
  ttlDays: z.number().int().min(MIN_CHANNEL_TTL_DAYS).max(MAX_CHANNEL_TTL_DAYS).optional(),
});
export type ExtendChannelBody = z.infer<typeof extendChannelBodySchema>;

// ---------------------------------------------------------------------------------------------
// Notification levels, thread follow / mute
// ---------------------------------------------------------------------------------------------

export const CHANNEL_NOTIFICATION_LEVEL_LABELS: Record<ChannelNotificationLevel, string> = {
  all: 'Wszystkie wiadomości',
  mentions: 'Tylko wzmianki',
  none: 'Wyciszony',
};

/** DMs notify about everything by default, channels only about mentions. */
export function defaultNotificationLevel(kind: ChannelKind): ChannelNotificationLevel {
  return kind === 'dm' || kind === 'group_dm' ? 'all' : 'mentions';
}

/**
 * Per-user thread state:
 * - following — notified about every reply (set automatically when you post / are mentioned)
 * - muted     — never notified about replies (mentions in the thread still notify unless the
 *               channel is `none`)
 * - none      — default
 */
export type ThreadSubscriptionState = 'following' | 'muted' | 'none';
export const THREAD_SUBSCRIPTION_STATES = ['following', 'muted', 'none'] as const satisfies readonly ThreadSubscriptionState[];

export interface ThreadSubscription {
  channelId: Id;
  /** root message id */
  threadId: Id;
  userId: Id;
  state: ThreadSubscriptionState;
  updatedAt: IsoDate;
}

export const channelNotificationBodySchema = z.object({ level: z.enum(['all', 'mentions', 'none']) });
export const threadSubscriptionBodySchema = z.object({ state: z.enum(['following', 'muted', 'none']) });

/** Extra options of a message post (chat send body). */
export const threadReplyOptionsSchema = z.object({
  /** thread reply that also appears in the channel („Wyślij też na kanał”) */
  alsoSendToChannel: z.boolean().default(false),
});
export type ThreadReplyOptions = z.input<typeof threadReplyOptionsSchema>;

export interface NotifyInput {
  channelKind: ChannelKind;
  /** the recipient's level for the channel (absent = default for the kind) */
  level?: ChannelNotificationLevel;
  /** the recipient is @mentioned by a real (non-`auto`) mention */
  mentioned: boolean;
  /** the message is a thread reply (not also sent to the channel) */
  isThreadReply: boolean;
  /** the recipient's state for that thread */
  threadState?: ThreadSubscriptionState;
  /** the recipient wrote the message */
  isAuthor?: boolean;
}

/**
 * PLAN §15.1 p.6 — should a message notify this recipient? Quiet by default: mentions, DMs,
 * replies in followed threads and channels set to „all”. `none` mutes everything.
 */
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

/**
 * Native (OS) notifications are held back while the person is active in Hive5 on another device —
 * in-app toasts still show. `activeElsewhere` = another session of the user sent activity within
 * NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS.
 */
export const NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS = 2 * 60_000;
export function shouldSendNativeNotification(opts: { activeElsewhere: boolean; thisDeviceFocused: boolean }): boolean {
  return !opts.activeElsewhere && !opts.thisDeviceFocused;
}

// ---------------------------------------------------------------------------------------------
// Owner chat commands for agents (PLAN §15.1 p.3d)
// ---------------------------------------------------------------------------------------------

/**
 * - stop  — interrupt the agent's current run in this conversation
 * - reset — start a new session (forget the conversation's resume id)
 * - off   — disable the agent (mentions stop starting runs) until re-enabled in its settings
 */
export type OwnerChatCommand = 'stop' | 'reset' | 'off';
export const OWNER_CHAT_COMMANDS = ['stop', 'reset', 'off'] as const satisfies readonly OwnerChatCommand[];

export const OWNER_CHAT_COMMAND_LABELS: Record<OwnerChatCommand, string> = {
  stop: 'Przerwij bieżący przebieg',
  reset: 'Zacznij nową sesję',
  off: 'Wyłącz agenta',
};

/**
 * Parse `!stop`, `!reset`, `!off` (case-insensitive, optionally preceded by agent mentions such
 * as `@reviewer !stop`). Anything else after the command makes it a normal message.
 */
export function parseOwnerCommand(body: string): OwnerChatCommand | null {
  const text = body
    .trim()
    // drop leading mentions: "@slug", "<@agent:uuid>" or "@[Name](agent:uuid)"
    .replace(/^(?:(?:<@[^>\s]+>|@\[[^\]]*\]\([^)]*\)|@[\w.-]+)\s*)+/u, '')
    .trim()
    .toLowerCase();
  const m = /^!(stop|reset|off)$/.exec(text);
  return m ? (m[1] as OwnerChatCommand) : null;
}
