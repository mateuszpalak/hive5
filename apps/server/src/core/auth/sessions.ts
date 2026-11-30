import type { Id, SessionClient, User } from '@hive/contracts';
import type { Db } from '../db.ts';
import { hmac, pkceChallenge, randomToken, safeEqual } from './tokens.ts';

export interface SessionRecord {
  id: Id;
  userId: Id;
  client: SessionClient;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export interface VerifiedSession {
  session: SessionRecord;
  user: User;
}

export const SESSION_TOKEN_PREFIX = 'hive_';
const AUTH_CODE_TTL_SECONDS = 120;
const TOUCH_INTERVAL_MS = 60_000;

export interface CreateSessionOptions {
  client: SessionClient;
  name?: string;
  userAgent?: string;
  ip?: string;
  ttlDays?: number;
}

/**
 * Opaque session tokens. Only HMAC(SESSION_SECRET, token) is stored, so a DB leak does not leak
 * usable tokens. The same token works as a cookie (browser) and as `Authorization: Bearer`.
 */
export class SessionStore {
  readonly #db: Db;
  readonly #secret: string;
  readonly #ttlDays: number;

  constructor(db: Db, secret: string, ttlDays: number) {
    this.#db = db;
    this.#secret = secret;
    this.#ttlDays = ttlDays;
  }

  hash(token: string): string {
    return hmac(this.#secret, token);
  }

  async create(userId: Id, opts: CreateSessionOptions): Promise<{ token: string; session: SessionRecord }> {
    const token = randomToken(32, SESSION_TOKEN_PREFIX);
    const ttlDays = opts.ttlDays ?? (opts.client === 'api' ? 365 : this.#ttlDays);
    const [session] = await this.#db<SessionRecord[]>`
      INSERT INTO sessions (user_id, token_hash, client, name, user_agent, ip, expires_at)
      VALUES (${userId}, ${this.hash(token)}, ${opts.client}, ${opts.name ?? ''}, ${(opts.userAgent ?? '').slice(0, 300)},
              ${opts.ip ?? ''}, now() + make_interval(days => ${ttlDays}))
      RETURNING id, user_id, client, name, created_at, last_used_at, expires_at`;
    return { token, session: session! };
  }

  async verify(token: string): Promise<VerifiedSession | null> {
    if (!token.startsWith(SESSION_TOKEN_PREFIX) || token.length > 200) return null;
    const rows = await this.#db<(SessionRecord & { email: string; userName: string; avatarUrl: string | null; userCreatedAt: string })[]>`
      SELECT s.id, s.user_id, s.client, s.name, s.created_at, s.last_used_at, s.expires_at,
             u.email, u.name AS user_name, u.avatar_url, u.created_at AS user_created_at
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ${this.hash(token)}
        AND s.revoked_at IS NULL AND s.expires_at > now() AND u.disabled_at IS NULL`;
    const row = rows[0];
    if (!row) return null;
    if (!row.lastUsedAt || Date.now() - Date.parse(row.lastUsedAt) > TOUCH_INTERVAL_MS) {
      // sliding expiry for interactive clients; api tokens keep their fixed expiry
      await this.#db`
        UPDATE sessions SET last_used_at = now(),
          expires_at = CASE WHEN client = 'api' THEN expires_at ELSE GREATEST(expires_at, now() + make_interval(days => ${this.#ttlDays})) END
        WHERE id = ${row.id}`;
    }
    return {
      session: {
        id: row.id,
        userId: row.userId,
        client: row.client,
        name: row.name,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        expiresAt: row.expiresAt,
      },
      user: { id: row.userId, email: row.email, name: row.userName, avatarUrl: row.avatarUrl, createdAt: row.userCreatedAt },
    };
  }

  async isActive(sessionId: Id): Promise<boolean> {
    const rows = await this.#db`
      SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ${sessionId} AND s.revoked_at IS NULL AND s.expires_at > now() AND u.disabled_at IS NULL`;
    return rows.length > 0;
  }

  readonly #revokedListeners = new Set<(sessionId: Id) => void>();

  /** Called after a session is revoked (the WS hub closes its connections). */
  onRevoked(listener: (sessionId: Id) => void): () => void {
    this.#revokedListeners.add(listener);
    return () => this.#revokedListeners.delete(listener);
  }

  #notifyRevoked(sessionId: Id): void {
    for (const l of this.#revokedListeners) {
      try {
        l(sessionId);
      } catch {
        /* listeners never break a logout */
      }
    }
  }

  async revoke(sessionId: Id): Promise<void> {
    await this.#db`UPDATE sessions SET revoked_at = now() WHERE id = ${sessionId} AND revoked_at IS NULL`;
    this.#notifyRevoked(sessionId);
  }

  async revokeForUser(userId: Id, sessionId: Id): Promise<boolean> {
    const rows = await this.#db`
      UPDATE sessions SET revoked_at = now() WHERE id = ${sessionId} AND user_id = ${userId} AND revoked_at IS NULL RETURNING id`;
    if (rows.length > 0) this.#notifyRevoked(sessionId);
    return rows.length > 0;
  }

  /** PLQ-477: end every session and API token of a user (removed from their last org) */
  async revokeAllForUser(userId: Id): Promise<number> {
    const rows = await this.#db<{ id: Id }[]>`UPDATE sessions SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL RETURNING id`;
    for (const r of rows) this.#notifyRevoked(r.id);
    return rows.length;
  }

  async listApiTokens(userId: Id): Promise<SessionRecord[]> {
    return this.#db<SessionRecord[]>`
      SELECT id, user_id, client, name, created_at, last_used_at, expires_at FROM sessions
      WHERE user_id = ${userId} AND client = 'api' AND revoked_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC`;
  }

  /** One-time code for desktop/mobile logins. `challenge` = optional client PKCE S256 challenge. */
  async createAuthCode(userId: Id, client: SessionClient, challenge: string | null): Promise<string> {
    const code = randomToken(32);
    await this.#db`
      INSERT INTO auth_codes (code_hash, user_id, client, client_challenge, expires_at)
      VALUES (${this.hash(code)}, ${userId}, ${client}, ${challenge}, now() + make_interval(secs => ${AUTH_CODE_TTL_SECONDS}))`;
    return code;
  }

  /** Atomically consume a one-time code. Returns null when unknown, used, expired or PKCE fails. */
  async consumeAuthCode(code: string, verifier?: string): Promise<{ userId: Id; client: SessionClient } | null> {
    const rows = await this.#db<{ userId: Id; client: SessionClient; clientChallenge: string | null }[]>`
      UPDATE auth_codes SET used_at = now()
      WHERE code_hash = ${this.hash(code)} AND used_at IS NULL AND expires_at > now()
      RETURNING user_id, client, client_challenge`;
    const row = rows[0];
    if (!row) return null;
    // every native code is bound to a PKCE challenge; a code without one is never redeemable
    if (!row.clientChallenge || !verifier || !safeEqual(pkceChallenge(verifier), row.clientChallenge)) return null;
    return { userId: row.userId, client: row.client };
  }

  /** Housekeeping: drop expired codes/states/sessions. */
  async cleanup(): Promise<void> {
    await this.#db`DELETE FROM auth_codes WHERE expires_at < now() - interval '1 day'`;
    await this.#db`DELETE FROM oauth_states WHERE created_at < now() - interval '1 day'`;
    await this.#db`DELETE FROM sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`;
  }
}
