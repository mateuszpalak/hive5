import { DECISION_TOKEN_PREFIX, type DecisionScope, type DecisionTokenInfo, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, hmac, notFound, randomToken } from '../../sdk.ts';
import type { Chat } from './service.ts';

/**
 * PLQ-432 — decision tokens for scripts and CI (`hive ask`). Scope `decisions:ask` only: create
 * decisions as the token's owner and read the decisions that owner asked. Only
 * HMAC(SESSION_SECRET, 'decision:' + token) is stored; the token is shown once. The prefix
 * `hive_dec_` never verifies as a session (no session row has its hash), so the token grants
 * nothing outside `/api/chat/decisions`.
 */

const MAX_ACTIVE_TOKENS = 50;
const TOUCH_INTERVAL_MS = 60_000;

export interface DecisionTokenPrincipal {
  tokenId: Id;
  userId: Id;
  orgId: Id;
  channelId: Id | null;
  scopes: DecisionScope[];
}

interface TokenRow {
  id: Id;
  name: string;
  scopes: DecisionScope[];
  channelId: Id | null;
  channelName: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export class DecisionTokens {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  #hash(token: string): string {
    return hmac(this.#ctx.config.sessionSecret, `decision:${token}`);
  }

  async list(userId: Id, orgId: Id): Promise<DecisionTokenInfo[]> {
    return this.#chat.db<TokenRow[]>`
      SELECT t.id, t.name, t.scopes, t.channel_id, c.name AS channel_name, t.created_at, t.last_used_at, t.expires_at
      FROM chat_decision_tokens t LEFT JOIN chat_channels c ON c.id = t.channel_id
      WHERE t.user_id = ${userId} AND t.org_id = ${orgId} AND t.revoked_at IS NULL AND t.expires_at > now()
      ORDER BY t.created_at DESC`;
  }

  async create(userId: Id, orgId: Id, input: { name: string; channelId: Id | null; expiresInDays: number }): Promise<{ token: string; info: DecisionTokenInfo }> {
    if (input.channelId) {
      const access = await this.#chat.access(userId, input.channelId).catch(() => null);
      if (!access?.canWrite || access.channel.orgId !== orgId) throw notFound('Channel not found');
      if (access.channel.kind === 'dm' || access.channel.kind === 'group_dm') throw badRequest('A token can be bound only to a channel, not to a direct conversation');
    }
    const [{ count } = { count: 0 }] = await this.#chat.db<{ count: number }[]>`
      SELECT count(*)::int AS count FROM chat_decision_tokens WHERE user_id = ${userId} AND revoked_at IS NULL AND expires_at > now()`;
    if (count >= MAX_ACTIVE_TOKENS) throw badRequest(`You already have ${MAX_ACTIVE_TOKENS} active decision tokens; revoke the unused ones`);
    const token = randomToken(32, DECISION_TOKEN_PREFIX);
    const [row] = await this.#chat.db<{ id: Id }[]>`
      INSERT INTO chat_decision_tokens (org_id, user_id, name, token_hash, channel_id, expires_at)
      VALUES (${orgId}, ${userId}, ${input.name}, ${this.#hash(token)}, ${input.channelId}, now() + make_interval(days => ${input.expiresInDays}))
      RETURNING id`;
    const info = (await this.list(userId, orgId)).find((t) => t.id === row!.id)!;
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'chat.decision_token.created', target: `decision_token:${row!.id}`, data: { channelId: input.channelId } });
    return { token, info };
  }

  async revoke(userId: Id, orgId: Id, tokenId: Id): Promise<void> {
    const rows = await this.#chat.db`
      UPDATE chat_decision_tokens SET revoked_at = now()
      WHERE id = ${tokenId} AND user_id = ${userId} AND org_id = ${orgId} AND revoked_at IS NULL RETURNING id`;
    if (rows.length === 0) throw notFound('Token not found');
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'chat.decision_token.revoked', target: `decision_token:${tokenId}` });
  }

  /** The token's principal, or null (unknown, revoked, expired, owner disabled or no longer in the org). */
  async resolve(token: string): Promise<DecisionTokenPrincipal | null> {
    if (!token.startsWith(DECISION_TOKEN_PREFIX) || token.length > 200) return null;
    const [row] = await this.#chat.db<(DecisionTokenPrincipal & { id: Id; lastUsedAt: string | null })[]>`
      SELECT t.id, t.id AS token_id, t.user_id, t.org_id, t.channel_id, t.scopes, t.last_used_at
      FROM chat_decision_tokens t
      JOIN users u ON u.id = t.user_id AND u.disabled_at IS NULL
      JOIN org_members om ON om.org_id = t.org_id AND om.user_id = t.user_id
      WHERE t.token_hash = ${this.#hash(token)} AND t.revoked_at IS NULL AND t.expires_at > now()`;
    if (!row) return null;
    if (!row.lastUsedAt || Date.now() - new Date(row.lastUsedAt).getTime() > TOUCH_INTERVAL_MS) {
      await this.#chat.db`UPDATE chat_decision_tokens SET last_used_at = now() WHERE id = ${row.id}`;
    }
    return { tokenId: row.tokenId, userId: row.userId, orgId: row.orgId, channelId: row.channelId, scopes: row.scopes };
  }

  static require(principal: DecisionTokenPrincipal, scope: DecisionScope): void {
    if (!principal.scopes.includes(scope)) throw forbidden(`The token does not have the ${scope} permission`);
  }
}
