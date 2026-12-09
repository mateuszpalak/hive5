import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { serverContractInfo, WS_CLOSE, wsClientMessageSchema, type Id, type ModulesOff, type PresenceStatus, type WsClientMessage, type WsServerMessage } from '@hive/contracts';
import type { AuthUser } from './auth/guards.ts';
import { extractToken } from './auth/guards.ts';
import type { EventBus } from './bus.ts';
import type { Identity } from './identity.ts';
import type { Logger } from './logger.ts';

interface Connection {
  id: string;
  user: AuthUser;
  socket: WebSocket;
  orgIds: Set<Id>;
  topics: Set<string>;
  alive: boolean;
  status: 'online' | 'away';
  lastTyping: Map<string, number>;
}

/** Presence API available to modules as `ctx.presence`. */
export interface PresenceApi {
  status(userId: Id): PresenceStatus;
  isOnline(userId: Id): boolean;
  /** online/away users (optionally only members of an org) */
  list(orgId?: Id): { userId: Id; status: PresenceStatus }[];
  /**
   * Re-run topic authorization for a user's open connections and drop topics they may no longer
   * see (call after access was revoked, e.g. removal from a private channel).
   */
  revalidateTopics(userId: Id, topicPrefix?: string): Promise<void>;
}

const HEARTBEAT_MS = 30_000;
const OFFLINE_GRACE_MS = 5_000;
const TYPING_THROTTLE_MS = 2_000;
const MAX_TOPICS = 200;
/** sessions of open connections are re-verified this often (revoked / expired → closed) */
const SESSION_RECHECK_MS = 2 * 60_000;

/**
 * Single WebSocket endpoint (/ws). Authenticates with Bearer header, session cookie or ?token=,
 * implements topic subscriptions, presence (online/away/offline) and typing indicators, and is the
 * delivery transport for the EventBus.
 */
export class WsHub implements PresenceApi {
  readonly #connections = new Map<string, Connection>();
  readonly #byUser = new Map<Id, Set<Connection>>();
  readonly #offlineTimers = new Map<Id, NodeJS.Timeout>();
  readonly #bus: EventBus;
  readonly #identity: Identity;
  readonly #log: Logger;
  #heartbeat: NodeJS.Timeout | null = null;
  #sessionCheck: NodeJS.Timeout | null = null;
  #isSessionActive: ((sessionId: Id) => Promise<boolean>) | null = null;
  #modulesOff: ((orgId: Id) => Promise<string[]>) | null = null;

  constructor(bus: EventBus, identity: Identity, log: Logger) {
    this.#bus = bus;
    this.#identity = identity;
    this.#log = log;
    bus.setTransport({
      sendToUsers: (userIds, message) => this.sendToUsers(userIds, message),
      sendToTopic: (topic, message) => this.sendToTopic(topic, message),
    });
  }

  register(
    app: FastifyInstance,
    verifyToken: (token: string) => Promise<AuthUser | null>,
    opts: {
      isSessionActive?: (sessionId: Id) => Promise<boolean>;
      /** PLQ-636 (D86): the optional modules that are off in an org, sent in the hello */
      modulesOff?: (orgId: Id) => Promise<string[]>;
    } = {},
  ): void {
    this.#isSessionActive = opts.isSessionActive ?? null;
    this.#modulesOff = opts.modulesOff ?? null;
    app.get('/ws', { websocket: true }, async (socket, req) => {
      // Buffer messages that arrive while we authenticate (listeners must be attached synchronously).
      const early: string[] = [];
      const buffer = (raw: Buffer) => early.push(raw.toString());
      socket.on('message', buffer);
      // The auth hook already ran for cookie/bearer; ?token= is only accepted on this route.
      let user = req.user;
      if (!user) {
        const token = extractToken(req, { allowQuery: true });
        user = token ? await verifyToken(token) : null;
      }
      if (!user) {
        socket.close(WS_CLOSE.unauthorized, 'unauthorized');
        return;
      }
      const conn = await this.#accept(socket, user);
      socket.off('message', buffer);
      for (const raw of early) await this.#onMessage(conn, raw).catch((err) => this.#log.error({ err }, 'ws message handling failed'));
    });

    this.#heartbeat = setInterval(() => {
      for (const conn of this.#connections.values()) {
        if (!conn.alive) {
          conn.socket.terminate();
          continue;
        }
        conn.alive = false;
        conn.socket.ping();
      }
    }, HEARTBEAT_MS);
    this.#heartbeat.unref();

    if (this.#isSessionActive) {
      this.#sessionCheck = setInterval(() => void this.recheckSessions().catch((err) => this.#log.warn({ err }, 'ws session recheck failed')), SESSION_RECHECK_MS);
      this.#sessionCheck.unref();
    }
  }

  /** Close every connection opened with this session (logout / token revoked). */
  closeSession(sessionId: Id): void {
    for (const conn of this.#connections.values()) {
      if (conn.user.sessionId === sessionId) conn.socket.close(WS_CLOSE.unauthorized, 'session revoked');
    }
  }

  /** Close connections whose session is no longer valid (revoked elsewhere, expired, user disabled). */
  async recheckSessions(): Promise<void> {
    const check = this.#isSessionActive;
    if (!check) return;
    const sessions = new Set([...this.#connections.values()].map((c) => c.user.sessionId));
    for (const sessionId of sessions) {
      if (!(await check(sessionId).catch(() => true))) this.closeSession(sessionId);
    }
  }

  async revalidateTopics(userId: Id, topicPrefix?: string): Promise<void> {
    for (const conn of this.#byUser.get(userId) ?? []) {
      const dropped: string[] = [];
      for (const topic of [...conn.topics]) {
        if (topicPrefix && !topic.startsWith(topicPrefix)) continue;
        const ok = await this.#bus.authorizeTopic(userId, topic).catch(() => false);
        if (!ok) {
          conn.topics.delete(topic);
          dropped.push(topic);
        }
      }
      if (dropped.length) this.#send(conn, { t: 'subscribed', topics: [], denied: dropped });
    }
  }

  async #accept(socket: WebSocket, user: AuthUser): Promise<Connection> {
    const orgs = await this.#identity.listOrgs(user.id);
    // before the connection is registered: no event frame may reach the client ahead of the hello
    const modulesOff = await this.#helloModulesOff(new Set(orgs.map((o) => o.id)));
    const conn: Connection = {
      id: randomUUID(),
      user,
      socket,
      orgIds: new Set(orgs.map((o) => o.id)),
      topics: new Set(),
      alive: true,
      status: 'online',
      lastTyping: new Map(),
    };
    const wasOnline = this.isOnline(user.id);
    this.#connections.set(conn.id, conn);
    let set = this.#byUser.get(user.id);
    if (!set) this.#byUser.set(user.id, (set = new Set()));
    set.add(conn);
    const pendingOffline = this.#offlineTimers.get(user.id);
    if (pendingOffline) {
      clearTimeout(pendingOffline);
      this.#offlineTimers.delete(user.id);
    }

    socket.on('pong', () => (conn.alive = true));
    socket.on('message', (raw) => {
      conn.alive = true;
      void this.#onMessage(conn, raw.toString()).catch((err) => this.#log.error({ err }, 'ws message handling failed'));
    });
    socket.on('close', () => this.#onClose(conn));
    socket.on('error', (err) => this.#log.debug({ err }, 'ws socket error'));

    const online = new Map<Id, PresenceStatus>();
    for (const orgId of conn.orgIds) for (const p of this.list(orgId)) online.set(p.userId, p.status);
    this.#send(conn, {
      t: 'hello',
      userId: user.id,
      connectionId: conn.id,
      online: [...online].map(([userId, status]) => ({ userId, status })),
      ...serverContractInfo(),
      ...(modulesOff ? { modulesOff } : {}),
    });
    if (!wasOnline) this.#broadcastPresence(user.id);
    return conn;
  }

  /** null when unknown (no provider or it failed): the client then keeps its last state or asks GET /api/modules */
  async #helloModulesOff(orgIds: Set<Id>): Promise<ModulesOff | null> {
    const resolve = this.#modulesOff;
    if (!resolve) return null;
    try {
      return await Promise.all([...orgIds].map(async (orgId) => ({ orgId, ids: await resolve(orgId) })));
    } catch (err) {
      this.#log.warn({ err }, 'ws hello: module state unavailable');
      return null;
    }
  }

  async #onMessage(conn: Connection, raw: string): Promise<void> {
    let msg: WsClientMessage;
    try {
      msg = wsClientMessageSchema.parse(JSON.parse(raw));
    } catch {
      this.#send(conn, { t: 'error', code: 'bad_message', message: 'Invalid WS message' });
      return;
    }
    switch (msg.t) {
      case 'ping':
        this.#send(conn, { t: 'pong', ...(msg.id ? { id: msg.id } : {}) });
        return;
      case 'subscribe': {
        const granted: string[] = [];
        const denied: string[] = [];
        for (const topic of msg.topics) {
          if (conn.topics.size >= MAX_TOPICS) {
            denied.push(topic);
            continue;
          }
          if (await this.#bus.authorizeTopic(conn.user.id, topic)) {
            conn.topics.add(topic);
            granted.push(topic);
          } else denied.push(topic);
        }
        this.#send(conn, { t: 'subscribed', topics: granted, denied });
        return;
      }
      case 'unsubscribe':
        for (const topic of msg.topics) conn.topics.delete(topic);
        return;
      case 'presence': {
        const before = this.status(conn.user.id);
        conn.status = msg.status;
        if (this.status(conn.user.id) !== before) this.#broadcastPresence(conn.user.id);
        return;
      }
      case 'typing': {
        const key = `${msg.channelId}:${msg.threadId ?? ''}`;
        const now = Date.now();
        if (now - (conn.lastTyping.get(key) ?? 0) < TYPING_THROTTLE_MS) return;
        conn.lastTyping.set(key, now);
        if (!this.#bus.hasAudienceResolver('channel')) return;
        const { userIds } = await this.#bus.resolveAudience({ channel: msg.channelId });
        if (!userIds.has(conn.user.id)) return;
        userIds.delete(conn.user.id);
        this.sendToUsers(userIds, { t: 'typing', userId: conn.user.id, channelId: msg.channelId, threadId: msg.threadId ?? null });
        return;
      }
    }
  }

  #onClose(conn: Connection): void {
    this.#connections.delete(conn.id);
    const set = this.#byUser.get(conn.user.id);
    set?.delete(conn);
    if (set && set.size === 0) {
      this.#byUser.delete(conn.user.id);
      const timer = setTimeout(() => {
        this.#offlineTimers.delete(conn.user.id);
        if (!this.isOnline(conn.user.id)) this.#broadcastPresence(conn.user.id, conn.orgIds);
      }, OFFLINE_GRACE_MS);
      timer.unref();
      this.#offlineTimers.set(conn.user.id, timer);
    }
  }

  #broadcastPresence(userId: Id, fallbackOrgIds?: Set<Id>): void {
    const status = this.status(userId);
    const orgIds = new Set<Id>(fallbackOrgIds ?? []);
    for (const c of this.#byUser.get(userId) ?? []) for (const o of c.orgIds) orgIds.add(o);
    const frame: WsServerMessage = { t: 'presence', userId, status };
    for (const conn of this.#connections.values()) {
      if (conn.user.id === userId) continue;
      if ([...conn.orgIds].some((o) => orgIds.has(o))) this.#send(conn, frame);
    }
    void this.#bus.emit('presence.changed', { userId, status });
  }

  #send(conn: Connection, message: WsServerMessage): void {
    if (conn.socket.readyState !== conn.socket.OPEN) return;
    conn.socket.send(JSON.stringify(message));
  }

  sendToUsers(userIds: Iterable<Id>, message: WsServerMessage): void {
    const data = JSON.stringify(message);
    for (const userId of userIds) {
      for (const conn of this.#byUser.get(userId) ?? []) {
        if (conn.socket.readyState === conn.socket.OPEN) conn.socket.send(data);
      }
    }
  }

  sendToTopic(topic: string, message: WsServerMessage): void {
    const data = JSON.stringify(message);
    for (const conn of this.#connections.values()) {
      if (conn.topics.has(topic) && conn.socket.readyState === conn.socket.OPEN) conn.socket.send(data);
    }
  }

  /** Refresh cached org ids for a user's open connections (after membership changes). */
  async refreshUser(userId: Id): Promise<void> {
    const conns = this.#byUser.get(userId);
    if (!conns) return;
    const orgs = await this.#identity.listOrgs(userId);
    for (const conn of conns) conn.orgIds = new Set(orgs.map((o) => o.id));
  }

  status(userId: Id): PresenceStatus {
    const conns = this.#byUser.get(userId);
    if (!conns || conns.size === 0) return 'offline';
    return [...conns].some((c) => c.status === 'online') ? 'online' : 'away';
  }

  isOnline(userId: Id): boolean {
    return this.status(userId) !== 'offline';
  }

  list(orgId?: Id): { userId: Id; status: PresenceStatus }[] {
    const out: { userId: Id; status: PresenceStatus }[] = [];
    for (const [userId, conns] of this.#byUser) {
      if (orgId && ![...conns].some((c) => c.orgIds.has(orgId))) continue;
      out.push({ userId, status: this.status(userId) });
    }
    return out;
  }

  get connectionCount(): number {
    return this.#connections.size;
  }

  close(): void {
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    if (this.#sessionCheck) clearInterval(this.#sessionCheck);
    for (const t of this.#offlineTimers.values()) clearTimeout(t);
    this.#offlineTimers.clear();
    for (const conn of this.#connections.values()) conn.socket.close(WS_CLOSE.serverShutdown, 'server shutdown');
    this.#bus.setTransport(null);
  }
}
