import { createHash, timingSafeEqual } from 'node:crypto';
import {
  HOST_RUNNER_CLAIM_TTL_MIN,
  HOST_RUNNER_POLL_INTERVAL_S,
  HOST_RUNNER_SECRET_PREFIX,
  hostRunnerPollBodySchema,
  type HostRunnerInfo,
  type HostRunnerPollResponse,
  type Id,
  type IsoDate,
  type RunnerPairingTokenCreated,
} from '@hive/contracts';
import { HttpError, conflict, forbidden, notFound, sm, unauthorized, type ModuleContext, type Queryable } from '../../sdk.ts';
import type { PairingTokensRepo, TokenBox } from './pairing.ts';

/**
 * PLQ-590 (D64 2b, extends D48): the host runner `server.sh` installs at install time, unpaired.
 *
 *   POST /api/runners/host/poll    runner: Authorization: Bearer hive_host_… → unclaimed | claimed (pairing token once)
 *   GET  /api/runners/host         admin: HostRunnerInfo (only the server's first org sees it)
 *   POST /api/runners/host/claim   the first admin: one click, once, audited → the host becomes their own device
 *   POST /api/runners/host/remove  the first admin: the runner stops at its next poll (audited)
 *
 * The host secret stays on the host (the runner's state, 0600); the server knows only its SHA-256
 * (`HIVE_HOST_RUNNER_SECRET_HASH`). An unclaimed host runner has no device, so it gets no runs.
 * Claiming mints an ordinary one-time pairing token (D48) for the claimant with `useAsMyDevice`;
 * the runner picks it up on its next poll and redeems it like `runner.sh --token-stdin` would, so
 * the device, its owner and the audit trail are the ones of any other pairing.
 */

/** the runner counts as connected while it asked within this window (three poll intervals) */
const ONLINE_WINDOW_MS = 3 * HOST_RUNNER_POLL_INTERVAL_S * 1000;

interface ClaimRow {
  secretHash: string;
  orgId: Id;
  status: 'claimed' | 'delivered' | 'removed';
  decidedBy: Id | null;
  decidedAt: IsoDate;
  pairingTokenId: Id | null;
  tokenEnc: string | null;
  name: string | null;
  os: string | null;
  runnerVersion: string | null;
  // the claim's pairing token (LEFT JOIN runner_pairing_tokens)
  tokenUsedAt: IsoDate | null;
  tokenExpiresAt: IsoDate | null;
  tokenRevokedAt: IsoDate | null;
  tokenDeviceId: Id | null;
}

class HostClaimsRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async get(secretHash: string): Promise<ClaimRow | null> {
    const [row] = await this.#db<ClaimRow[]>`
      SELECT c.*, t.used_at AS token_used_at, t.expires_at AS token_expires_at, t.revoked_at AS token_revoked_at, t.device_id AS token_device_id
      FROM runner_host_claims c LEFT JOIN runner_pairing_tokens t ON t.id = c.pairing_token_id
      WHERE c.secret_hash = ${secretHash}`;
    return row ?? null;
  }

  /** exactly one claim or removal wins */
  async insert(input: {
    secretHash: string;
    orgId: Id;
    status: 'claimed' | 'removed';
    decidedBy: Id;
    pairingTokenId: Id | null;
    tokenEnc: string | null;
    name: string | null;
    os: string | null;
    runnerVersion: string | null;
  }): Promise<boolean> {
    const rows = await this.#db`
      INSERT INTO runner_host_claims (secret_hash, org_id, status, decided_by, pairing_token_id, token_enc, name, os, runner_version)
      VALUES (${input.secretHash}, ${input.orgId}, ${input.status}, ${input.decidedBy}, ${input.pairingTokenId}, ${input.tokenEnc}, ${input.name}, ${input.os}, ${input.runnerVersion})
      ON CONFLICT (secret_hash) DO NOTHING RETURNING secret_hash`;
    return rows.length === 1;
  }

  /** a claim whose pairing token was never redeemed in time: back to unclaimed */
  async dropLapsed(secretHash: string): Promise<boolean> {
    const rows = await this.#db`
      DELETE FROM runner_host_claims c USING runner_pairing_tokens t
      WHERE c.secret_hash = ${secretHash} AND c.status IN ('claimed', 'delivered') AND t.id = c.pairing_token_id
        AND t.used_at IS NULL AND (t.revoked_at IS NOT NULL OR t.expires_at <= now())
      RETURNING c.secret_hash`;
    return rows.length === 1;
  }

  /** hand the pairing token out once: claimed → delivered, sealed token wiped */
  async deliver(secretHash: string): Promise<string | null> {
    const [row] = await this.#db<{ tokenEnc: string | null }[]>`
      UPDATE runner_host_claims c SET status = 'delivered', token_enc = NULL
      FROM (SELECT secret_hash, token_enc FROM runner_host_claims WHERE secret_hash = ${secretHash} AND status = 'claimed' FOR UPDATE) old
      WHERE c.secret_hash = old.secret_hash RETURNING old.token_enc`;
    return row?.tokenEnc ?? null;
  }

  /** claimed but not paired yet → removed (the claim's token is revoked by the caller) */
  async removeUnpaired(secretHash: string, userId: Id): Promise<boolean> {
    const rows = await this.#db`
      UPDATE runner_host_claims c SET status = 'removed', token_enc = NULL, decided_by = ${userId}, decided_at = now()
      WHERE c.secret_hash = ${secretHash} AND c.status IN ('claimed', 'delivered')
        AND NOT EXISTS (SELECT 1 FROM runner_pairing_tokens t WHERE t.id = c.pairing_token_id AND t.used_at IS NOT NULL)
      RETURNING c.secret_hash`;
    return rows.length === 1;
  }

  /**
   * The server's first admin: an owner or admin (not disabled) of the oldest org, the earliest
   * account first. On a fresh install that is the account created with the setup token (D50).
   */
  async firstAdmin(): Promise<{ orgId: Id; userId: Id } | null> {
    const [row] = await this.#db<{ orgId: Id; userId: Id }[]>`
      SELECT m.org_id, m.user_id FROM org_members m
      JOIN orgs o ON o.id = m.org_id JOIN users u ON u.id = m.user_id
      WHERE m.role IN ('owner', 'admin') AND u.disabled_at IS NULL
      ORDER BY o.created_at, o.id, u.created_at, u.id LIMIT 1`;
    return row ?? null;
  }
}

/** `HIVE_HOST_RUNNER_SECRET_HASH`: 64 hex characters, or null (no host runner was set up) */
export function hostSecretHash(raw: string | undefined): string | null {
  const v = (raw ?? '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

export function registerHostRunner(
  ctx: ModuleContext,
  deps: {
    box: TokenBox;
    pairingTokens: PairingTokensRepo;
    mintPairingToken: (input: { orgId: Id; userId: Id; ip: string | null; name: string | null; ttlMinutes: number; useAsMyDevice: boolean; via: 'host_claim' }) => Promise<RunnerPairingTokenCreated>;
  },
): void {
  const raw = ctx.config.moduleEnv['HIVE_HOST_RUNNER_SECRET_HASH'];
  const secretHash = hostSecretHash(raw);
  if (raw && !secretHash) ctx.log.warn('HIVE_HOST_RUNNER_SECRET_HASH is not a SHA-256 in hex: the host runner cannot connect');
  const claims = new HostClaimsRepo(ctx.db);
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };

  // what the unclaimed runner said last (in memory: it asks every few seconds)
  let seen: { at: number; name: string; os: string; runnerVersion: string | null } | null = null;
  const online = () => seen !== null && Date.now() - seen.at < ONLINE_WINDOW_MS;

  const matches = (presented: string): boolean => {
    if (!secretHash || !presented.startsWith(HOST_RUNNER_SECRET_PREFIX) || presented.length > 200) return false;
    return timingSafeEqual(Buffer.from(sha256Hex(presented), 'hex'), Buffer.from(secretHash, 'hex'));
  };

  async function info(orgId: Id, userId: Id): Promise<HostRunnerInfo> {
    const none: HostRunnerInfo = { state: 'none', online: false, name: null, os: null, runnerVersion: null, lastSeenAt: null, canClaim: false, claimedBy: null, claimedAt: null, deviceId: null };
    if (!secretHash) return none;
    const first = await claims.firstAdmin();
    if (!first || first.orgId !== orgId) return none;
    await claims.dropLapsed(secretHash);
    const row = await claims.get(secretHash);
    if (row && row.orgId !== orgId) return none;
    const base = {
      ...none,
      online: online(),
      name: seen?.name ?? row?.name ?? null,
      os: seen?.os ?? row?.os ?? null,
      runnerVersion: seen?.runnerVersion ?? row?.runnerVersion ?? null,
      lastSeenAt: seen ? new Date(seen.at).toISOString() : null,
      canClaim: first.userId === userId,
    };
    if (!row) return { ...base, state: 'unclaimed' };
    const decided = { claimedBy: row.decidedBy, claimedAt: row.decidedAt };
    if (row.status === 'removed') return { ...base, state: 'removed', online: false };
    if (row.tokenUsedAt) return { ...base, ...decided, state: 'claimed', online: false, deviceId: row.tokenDeviceId };
    return { ...base, ...decided, state: 'connecting' };
  }

  async function assertFirstAdmin(orgId: Id, userId: Id): Promise<string> {
    if (!secretHash) throw notFound(sm('hostRunnerNotAvailable'));
    const first = await claims.firstAdmin();
    if (!first || first.orgId !== orgId) throw notFound(sm('hostRunnerNotAvailable'));
    if (first.userId !== userId) throw forbidden(sm('hostRunnerNotFirstAdmin'));
    return secretHash;
  }

  // No session: the host secret is the credential (Authorization header only). Unknown secret:
  // 401; removed or already paired: 410, and the runner stops asking.
  ctx.app.post('/host/poll', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<HostRunnerPollResponse> => {
    const header = req.headers.authorization ?? '';
    const presented = /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : '';
    if (!matches(presented)) {
      ctx.log.info({ ip: req.ip ?? null }, 'host runner secret refused');
      throw unauthorized(sm('hostRunnerSecretInvalid'));
    }
    const body = hostRunnerPollBodySchema.parse(req.body ?? {});
    seen = { at: Date.now(), name: body.name, os: body.os, runnerVersion: body.runnerVersion ?? null };
    const hash = secretHash!;
    await claims.dropLapsed(hash);
    const row = await claims.get(hash);
    if (row?.status === 'removed' || row?.tokenUsedAt) throw new HttpError(410, 'gone', sm('hostRunnerRemoved'));
    if (row?.status === 'claimed') {
      const sealed = await claims.deliver(hash);
      if (sealed) return { status: 'claimed', pairingToken: deps.box.open(sealed) };
    }
    // no claim yet, or the token is on its way (delivered, not redeemed yet)
    return { status: 'unclaimed', intervalSeconds: HOST_RUNNER_POLL_INTERVAL_S };
  });

  ctx.app.get('/host', admin, async (req): Promise<HostRunnerInfo> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    return info(org.id, user.id);
  });

  ctx.app.post('/host/claim', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<HostRunnerInfo> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const hash = await assertFirstAdmin(org.id, user.id);
    await claims.dropLapsed(hash);
    if (await claims.get(hash)) throw conflict(sm('hostRunnerNotAvailable'));
    if (!online() || !seen) throw conflict(sm('hostRunnerOffline'));
    const at = seen;
    const minted = await deps.mintPairingToken({ orgId: org.id, userId: user.id, ip: req.ip ?? null, name: at.name, ttlMinutes: HOST_RUNNER_CLAIM_TTL_MIN, useAsMyDevice: true, via: 'host_claim' });
    const won = await claims.insert({
      secretHash: hash,
      orgId: org.id,
      status: 'claimed',
      decidedBy: user.id,
      pairingTokenId: minted.id,
      tokenEnc: deps.box.seal(minted.token),
      name: at.name,
      os: at.os,
      runnerVersion: at.runnerVersion,
    });
    if (!won) {
      await deps.pairingTokens.revoke(minted.id, org.id);
      throw conflict(sm('hostRunnerNotAvailable'));
    }
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'runner.host.claimed',
      target: minted.id,
      data: { name: at.name, os: at.os, pairingTokenId: minted.id },
      ip: req.ip ?? null,
    });
    return info(org.id, user.id);
  });

  ctx.app.post('/host/remove', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<HostRunnerInfo> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const hash = await assertFirstAdmin(org.id, user.id);
    await claims.dropLapsed(hash);
    const row = await claims.get(hash);
    let removed: boolean;
    if (!row) {
      removed = await claims.insert({
        secretHash: hash,
        orgId: org.id,
        status: 'removed',
        decidedBy: user.id,
        pairingTokenId: null,
        tokenEnc: null,
        name: seen?.name ?? null,
        os: seen?.os ?? null,
        runnerVersion: seen?.runnerVersion ?? null,
      });
    } else if (row.status !== 'removed' && !row.tokenUsedAt) {
      // claimed, not paired yet: the token must not pair it any more
      removed = await claims.removeUnpaired(hash, user.id);
      if (removed && row.pairingTokenId) await deps.pairingTokens.revoke(row.pairingTokenId, row.orgId);
    } else {
      // removed already, or a device now: that one is revoked in Settings → Devices
      removed = false;
    }
    if (!removed) throw conflict(sm('hostRunnerNotAvailable'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.host.removed', target: null, data: { name: seen?.name ?? row?.name ?? null }, ip: req.ip ?? null });
    return info(org.id, user.id);
  });
}
