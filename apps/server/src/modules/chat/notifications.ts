import {
  NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS,
  defaultNotificationLevel,
  type ChannelKind,
  type ChannelNotificationLevel,
  type Id,
  type JsonObject,
  type Mention,
  type PostMessageInput,
  type ThreadSubscription,
  type ThreadSubscriptionState,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest } from '../../sdk.ts';
import type { ChatNotificationHints, ThreadSubscriptionInfo } from './types.ts';

/**
 * PLAN §15.1 p.6 — quiet notifications by default: per-channel levels, thread follow / mute
 * (with auto-follow), workflow attribution mentions that are not mentions, and the activity
 * tracker behind `activeElsewhere`.
 */

// ---------------------------------------------------------------------------------------------
// activity (activeElsewhere)
// ---------------------------------------------------------------------------------------------

const MAX_CLIENTS_PER_USER = 20;

/**
 * Last activity per user and client (a browser tab / desktop window / phone app, identified by an
 * opaque id the client generates). In memory: a restart only forgets the last 2 minutes.
 */
export class ActivityTracker {
  readonly #byUser = new Map<Id, Map<string, number>>();
  readonly #windowMs: number;

  constructor(windowMs = NATIVE_NOTIFICATION_ACTIVE_WINDOW_MS) {
    this.#windowMs = windowMs;
  }

  touch(userId: Id, clientId: string, at: number = Date.now()): void {
    let clients = this.#byUser.get(userId);
    if (!clients) this.#byUser.set(userId, (clients = new Map()));
    clients.delete(clientId);
    clients.set(clientId, at);
    this.#prune(userId, clients, at);
    // keep the most recent ones only (Map keeps insertion order — oldest first)
    while (clients.size > MAX_CLIENTS_PER_USER) clients.delete(clients.keys().next().value!);
  }

  /** clients of the user active within the window, most recent first */
  activeClients(userId: Id, now: number = Date.now()): string[] {
    const clients = this.#byUser.get(userId);
    if (!clients) return [];
    this.#prune(userId, clients, now);
    return [...clients.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  }

  hints(userId: Id, now: number = Date.now()): ChatNotificationHints {
    const activeClientIds = this.activeClients(userId, now);
    return { activeElsewhere: activeClientIds.length > 0, activeClientIds };
  }

  /** drop stale entries of every user (periodic) */
  sweep(now: number = Date.now()): void {
    for (const [userId, clients] of this.#byUser) this.#prune(userId, clients, now);
  }

  #prune(userId: Id, clients: Map<string, number>, now: number): void {
    for (const [id, at] of clients) if (now - at > this.#windowMs) clients.delete(id);
    if (clients.size === 0) this.#byUser.delete(userId);
  }
}

// ---------------------------------------------------------------------------------------------
// automatic (attribution) mentions
// ---------------------------------------------------------------------------------------------

const AUTOMATION_METADATA_KEYS = ['workflowRunId', 'automationId', 'automationRunId'] as const;

/**
 * Users whose mentions in this post are attribution only (PLAN §15.1 p.6): a workflow or
 * automation message tagging its owner / starter (`onBehalfOf`), plus explicit
 * `metadata.autoMentionUserIds` of non-human posts. People never produce auto mentions.
 */
export function autoMentionUserIds(input: Pick<PostMessageInput, 'author' | 'metadata' | 'onBehalfOf'>): Set<Id> {
  const out = new Set<Id>();
  if (input.author.kind === 'user') return out;
  const meta: JsonObject = input.metadata ?? {};
  const automated = AUTOMATION_METADATA_KEYS.some((k) => typeof meta[k] === 'string' && meta[k] !== '');
  if (automated && input.onBehalfOf) out.add(input.onBehalfOf.toLowerCase());
  const explicit = meta['autoMentionUserIds'];
  if (Array.isArray(explicit)) for (const id of explicit) if (typeof id === 'string') out.add(id.toLowerCase());
  return out;
}

export function markAutoMentions(mentions: Mention[], autoIds: ReadonlySet<Id>): Mention[] {
  if (autoIds.size === 0) return mentions;
  return mentions.map((m) => (m.kind === 'user' && autoIds.has(m.id.toLowerCase()) ? { ...m, auto: true } : m));
}

/** mentions that count for notifications / unread counters */
export function realUserMentions(mentions: readonly Mention[]): Id[] {
  return mentions.filter((m) => m.kind === 'user' && !m.auto).map((m) => m.id);
}

// ---------------------------------------------------------------------------------------------
// levels & thread subscriptions
// ---------------------------------------------------------------------------------------------

interface SubscriptionRow {
  threadId: Id;
  userId: Id;
  channelId: Id;
  state: ThreadSubscriptionState;
  explicit: boolean;
  updatedAt: string;
}

const toSubscription = (r: SubscriptionRow): ThreadSubscription => ({
  channelId: r.channelId,
  threadId: r.threadId,
  userId: r.userId,
  state: r.state,
  updatedAt: r.updatedAt,
});

export class ChatNotificationPrefs {
  readonly #ctx: ModuleContext;

  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
  }

  get #db() {
    return this.#ctx.db;
  }

  /** explicit levels of the channel's user members (absent = default for the kind) */
  async levels(channelId: Id, db: Queryable = this.#db): Promise<Map<Id, ChannelNotificationLevel>> {
    const rows = await db<{ memberId: Id; notificationLevel: ChannelNotificationLevel }[]>`
      SELECT member_id, notification_level FROM chat_channel_members
      WHERE channel_id = ${channelId} AND member_kind = 'user' AND notification_level IS NOT NULL`;
    return new Map(rows.map((r) => [r.memberId, r.notificationLevel]));
  }

  /** Set (or reset with null) my level; requires membership. */
  async setLevel(userId: Id, channelId: Id, kind: ChannelKind, level: ChannelNotificationLevel | null): Promise<ChannelNotificationLevel> {
    const res = await this.#db`
      UPDATE chat_channel_members SET notification_level = ${level}
      WHERE channel_id = ${channelId} AND member_kind = 'user' AND member_id = ${userId}`;
    if (!res.count) throw badRequest('Dołącz do rozmowy, aby zmienić powiadomienia');
    const effective = level ?? defaultNotificationLevel(kind);
    await this.#ctx.bus.emit('chat.channel.notifications.changed', { channelId, userId, level: effective }, { audience: { users: [userId] } });
    return effective;
  }

  async threadStates(threadId: Id, db: Queryable = this.#db): Promise<Map<Id, ThreadSubscriptionState>> {
    const rows = await db<{ userId: Id; state: ThreadSubscriptionState }[]>`
      SELECT user_id, state FROM chat_thread_subscriptions WHERE thread_id = ${threadId}`;
    return new Map(rows.map((r) => [r.userId, r.state]));
  }

  async getThread(userId: Id, threadId: Id): Promise<ThreadSubscriptionInfo> {
    const [row] = await this.#db<{ state: ThreadSubscriptionState; explicit: boolean }[]>`
      SELECT state, explicit FROM chat_thread_subscriptions WHERE thread_id = ${threadId} AND user_id = ${userId}`;
    return row ? { state: row.state, explicit: row.explicit } : { state: 'none', explicit: false };
  }

  /** An explicit choice of the person (never overridden by auto-follow). */
  async setThread(userId: Id, channelId: Id, threadId: Id, state: ThreadSubscriptionState): Promise<ThreadSubscription> {
    const [row] = await this.#db<SubscriptionRow[]>`
      INSERT INTO chat_thread_subscriptions (thread_id, user_id, channel_id, state, explicit)
      VALUES (${threadId}, ${userId}, ${channelId}, ${state}, true)
      ON CONFLICT (thread_id, user_id) DO UPDATE SET state = EXCLUDED.state, explicit = true, updated_at = now()
      RETURNING thread_id, user_id, channel_id, state, explicit, updated_at`;
    const subscription = toSubscription(row!);
    await this.#ctx.bus.emit('chat.thread.subscription.changed', { subscription }, { audience: { users: [userId] } });
    return subscription;
  }

  /**
   * Auto-follow (PLAN §15.1 p.6): people who post in a thread, are mentioned in it or started it.
   * Existing rows (explicit choices, earlier auto-follows) are left alone.
   */
  async autoFollow(channelId: Id, threadId: Id, userIds: Iterable<Id>, db: Queryable = this.#db): Promise<ThreadSubscription[]> {
    const ids = [...new Set(userIds)];
    if (!ids.length) return [];
    const rows = await db<SubscriptionRow[]>`
      INSERT INTO chat_thread_subscriptions (thread_id, user_id, channel_id, state, explicit)
      SELECT ${threadId}, u.id, ${channelId}, 'following', false FROM users u WHERE u.id = ANY(${ids}::uuid[])
      ON CONFLICT (thread_id, user_id) DO NOTHING
      RETURNING thread_id, user_id, channel_id, state, explicit, updated_at`;
    return rows.map(toSubscription);
  }

  async emitSubscriptions(subs: ThreadSubscription[]): Promise<void> {
    for (const subscription of subs)
      await this.#ctx.bus.emit('chat.thread.subscription.changed', { subscription }, { audience: { users: [subscription.userId] } });
  }
}
