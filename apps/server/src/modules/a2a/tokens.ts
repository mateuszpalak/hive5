import { A2A_TOKEN_MAX_DAYS, type A2AToken, type CreateA2ATokenBody, type Id } from '@hive/contracts';
import { hmac, randomToken, type Queryable } from '../../sdk.ts';

export const A2A_TOKEN_PREFIX = 'hivea2a_';
const HASH_PURPOSE = 'a2a-token:';
const MAX_TOKEN_LENGTH = 200;
const TOUCH_INTERVAL_SECONDS = 60;

export interface A2ATokenTarget {
  orgId: Id;
  agentId: Id;
}

export function createA2ATokens(db: Queryable, sessionSecret: string) {
  const hash = (token: string) => hmac(sessionSecret, `${HASH_PURPOSE}${token}`);
  const stillValid = () => db`
    t.revoked_at IS NULL AND t.expires_at > now() AND (u.password_changed_at IS NULL OR t.created_at > u.password_changed_at)`;

  return {
    async create(target: A2ATokenTarget, userId: Id, input: CreateA2ATokenBody): Promise<{ token: string; info: A2AToken }> {
      const token = randomToken(32, A2A_TOKEN_PREFIX);
      const days = Math.min(input.expiresInDays ?? A2A_TOKEN_MAX_DAYS, A2A_TOKEN_MAX_DAYS);
      const [row] = await db<{ id: Id }[]>`
        INSERT INTO a2a_tokens (org_id, agent_id, user_id, name, token_hash, expires_at)
        VALUES (${target.orgId}, ${target.agentId}, ${userId}, ${input.name}, ${hash(token)}, now() + make_interval(days => ${days}))
        RETURNING id`;
      const [info] = await this.list(target, { id: row!.id });
      return { token, info: info! };
    },

    list(target: A2ATokenTarget, filter: { userId?: Id; id?: Id } = {}): Promise<A2AToken[]> {
      return db<A2AToken[]>`
        SELECT t.id, t.agent_id, t.user_id, coalesce(nullif(u.name, ''), u.email) AS user_name, t.name, t.created_at, t.last_used_at, t.expires_at
        FROM a2a_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.org_id = ${target.orgId} AND t.agent_id = ${target.agentId} AND ${stillValid()}
          ${filter.userId ? db`AND t.user_id = ${filter.userId}` : db``}
          ${filter.id ? db`AND t.id = ${filter.id}` : db``}
        ORDER BY t.created_at DESC LIMIT 200`;
    },

    async revoke(target: A2ATokenTarget, id: Id, ownerId?: Id): Promise<boolean> {
      const rows = await db`
        UPDATE a2a_tokens SET revoked_at = now()
        WHERE id = ${id} AND org_id = ${target.orgId} AND agent_id = ${target.agentId} AND revoked_at IS NULL
          ${ownerId ? db`AND user_id = ${ownerId}` : db``}
        RETURNING id`;
      return rows.length > 0;
    },

    async revokeForMember(orgId: Id, userId: Id): Promise<void> {
      await db`UPDATE a2a_tokens SET revoked_at = now() WHERE org_id = ${orgId} AND user_id = ${userId} AND revoked_at IS NULL`;
    },

    async verify(token: string, target: A2ATokenTarget): Promise<{ userId: Id; name: string } | null> {
      if (!token.startsWith(A2A_TOKEN_PREFIX) || token.length > MAX_TOKEN_LENGTH) return null;
      const [row] = await db<{ id: Id; userId: Id; name: string }[]>`
        SELECT t.id, t.user_id, u.name FROM a2a_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ${hash(token)} AND t.org_id = ${target.orgId} AND t.agent_id = ${target.agentId}
          AND ${stillValid()} AND u.disabled_at IS NULL`;
      if (!row) return null;
      await db`
        UPDATE a2a_tokens SET last_used_at = now()
        WHERE id = ${row.id} AND (last_used_at IS NULL OR last_used_at < now() - make_interval(secs => ${TOUCH_INTERVAL_SECONDS}))`;
      return { userId: row.userId, name: row.name };
    },

    async acceptsLegacyApiToken(sessionId: Id): Promise<boolean> {
      const rows = await db`SELECT 1 FROM a2a_legacy_api_tokens WHERE session_id = ${sessionId}`;
      return rows.length > 0;
    },
  };
}

export type A2ATokens = ReturnType<typeof createA2ATokens>;
