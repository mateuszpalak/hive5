import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';
import type { Id, IsoDate } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

/**
 * Device-code pairing (docs/HIVE5-CORE.md §10.2). A runner asks for a pairing (no auth), shows the
 * user code, the logged-in user approves it in Settings → Devices, and the runner's poll
 * receives the device token exactly once. Pairings live 10 minutes.
 */

export const PAIRING_TTL_MS = 10 * 60_000;
export const PAIRING_POLL_INTERVAL_S = 3;

/** no 0/O/1/I/L: easy to read aloud and to type */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateUserCode(): string {
  const pick = () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]!;
  const part = () => Array.from({ length: 4 }, pick).join('');
  return `${part()}-${part()}`;
}

export type PairingStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'delivered';

export interface PairingRow {
  id: Id;
  userCode: string;
  pollTokenHash: string;
  name: string;
  os: string;
  runnerVersion: string | null;
  status: PairingStatus;
  decidedBy: Id | null;
  orgId: Id | null;
  deviceId: Id | null;
  tokenEnc: string | null;
  requesterIp: string | null;
  requesterAgent: string | null;
  createdAt: IsoDate;
  expiresAt: IsoDate;
  decidedAt: IsoDate | null;
}

/**
 * AES-256-GCM for the device token held between approval and the runner's poll, and (purpose
 * `hive-runner-tailscale`, PLQ-532) the org's Tailscale credentials. Each purpose has its own key.
 */
export class TokenBox {
  readonly #key: Buffer;
  constructor(secret: string, purpose = 'hive-runner-pairing') {
    this.#key = createHash('sha256').update(`${purpose}:${secret}`).digest();
  }
  seal(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
  }
  open(sealed: string): string {
    const [iv, tag, data] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
    if (!iv || !tag || !data) throw new Error('invalid sealed token');
    const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  }
}

export class PairingsRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async create(input: {
    userCode: string;
    pollTokenHash: string;
    name: string;
    os: string;
    runnerVersion: string | null;
    expiresAt: Date;
    requesterIp?: string | null;
    requesterAgent?: string | null;
  }): Promise<PairingRow> {
    const [row] = await this.#db<PairingRow[]>`
      INSERT INTO runner_pairings (user_code, poll_token_hash, name, os, runner_version, expires_at, requester_ip, requester_agent)
      VALUES (${input.userCode}, ${input.pollTokenHash}, ${input.name}, ${input.os}, ${input.runnerVersion}, ${input.expiresAt}, ${input.requesterIp ?? null}, ${(input.requesterAgent ?? '').slice(0, 200) || null})
      RETURNING *`;
    return row!;
  }

  async byCode(userCode: string): Promise<PairingRow | null> {
    const [row] = await this.#db<PairingRow[]>`SELECT * FROM runner_pairings WHERE user_code = ${userCode}`;
    return row ? this.#expired(row) : null;
  }

  async get(id: Id): Promise<PairingRow | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [row] = await this.#db<PairingRow[]>`SELECT * FROM runner_pairings WHERE id = ${id}`;
    return row ? this.#expired(row) : null;
  }

  #expired(row: PairingRow): PairingRow {
    return row.status === 'pending' && new Date(row.expiresAt).getTime() < Date.now() ? { ...row, status: 'expired' } : row;
  }

  /** pending → approved (atomically; false when someone else decided / it expired) */
  async approve(id: Id, input: { userId: Id; orgId: Id; deviceId: Id; tokenEnc: string }): Promise<boolean> {
    const rows = await this.#db`
      UPDATE runner_pairings SET status = 'approved', decided_by = ${input.userId}, org_id = ${input.orgId}, device_id = ${input.deviceId},
        token_enc = ${input.tokenEnc}, decided_at = now()
      WHERE id = ${id} AND status = 'pending' AND expires_at > now() RETURNING id`;
    return rows.length === 1;
  }

  async deny(id: Id, userId: Id): Promise<boolean> {
    const rows = await this.#db`
      UPDATE runner_pairings SET status = 'denied', decided_by = ${userId}, decided_at = now()
      WHERE id = ${id} AND status = 'pending' RETURNING id`;
    return rows.length === 1;
  }

  /** hand the token out once: approved → delivered, token wiped */
  async deliver(id: Id): Promise<{ deviceId: Id | null; tokenEnc: string | null } | null> {
    const [row] = await this.#db<{ deviceId: Id | null; tokenEnc: string | null }[]>`
      UPDATE runner_pairings p SET status = 'delivered', token_enc = NULL
      FROM (SELECT id, token_enc FROM runner_pairings WHERE id = ${id} AND status = 'approved' FOR UPDATE) old
      WHERE p.id = old.id RETURNING p.device_id, old.token_enc`;
    return row ?? null;
  }

  async cleanup(): Promise<void> {
    await this.#db`DELETE FROM runner_pairings WHERE expires_at < now() - interval '1 day'`;
    await this.#db`UPDATE runner_pairings SET token_enc = NULL WHERE token_enc IS NOT NULL AND expires_at < now()`;
  }
}

/**
 * One-time runner pairing tokens (PLQ-506, migration 805): an org admin mints a short-lived,
 * single-use token with scope `runner`; a headless machine redeems it once for a device token
 * owned by that admin. Only the HMAC of the token is stored.
 */
export interface PairingTokenRow {
  id: Id;
  orgId: Id;
  createdBy: Id;
  tokenHash: string;
  scope: 'runner';
  name: string | null;
  myDevice: boolean;
  createdAt: IsoDate;
  expiresAt: IsoDate;
  usedAt: IsoDate | null;
  usedIp: string | null;
  deviceId: Id | null;
  revokedAt: IsoDate | null;
}

export type PairingTokenStatus = 'active' | 'used' | 'expired' | 'revoked';

export function pairingTokenStatus(row: Pick<PairingTokenRow, 'usedAt' | 'revokedAt' | 'expiresAt'>, now = Date.now()): PairingTokenStatus {
  if (row.usedAt) return 'used';
  if (row.revokedAt) return 'revoked';
  return new Date(row.expiresAt).getTime() <= now ? 'expired' : 'active';
}

export class PairingTokensRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async create(input: { orgId: Id; createdBy: Id; tokenHash: string; name: string | null; myDevice: boolean; expiresAt: Date }): Promise<PairingTokenRow> {
    const [row] = await this.#db<PairingTokenRow[]>`
      INSERT INTO runner_pairing_tokens (org_id, created_by, token_hash, name, my_device, expires_at)
      VALUES (${input.orgId}, ${input.createdBy}, ${input.tokenHash}, ${input.name}, ${input.myDevice}, ${input.expiresAt})
      RETURNING *`;
    return row!;
  }

  /** the org's tokens of the last 7 days, newest first */
  async recent(orgId: Id): Promise<PairingTokenRow[]> {
    return this.#db<PairingTokenRow[]>`
      SELECT * FROM runner_pairing_tokens WHERE org_id = ${orgId} AND created_at > now() - interval '7 days'
      ORDER BY created_at DESC LIMIT 100`;
  }

  /** active → used, atomically (exactly one redeem wins); null when unknown, used, expired or revoked */
  async consume(tokenHash: string, ip: string | null): Promise<PairingTokenRow | null> {
    const [row] = await this.#db<PairingTokenRow[]>`
      UPDATE runner_pairing_tokens SET used_at = now(), used_ip = ${ip}
      WHERE token_hash = ${tokenHash} AND scope = 'runner' AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
      RETURNING *`;
    return row ?? null;
  }

  async setDevice(id: Id, deviceId: Id): Promise<void> {
    await this.#db`UPDATE runner_pairing_tokens SET device_id = ${deviceId} WHERE id = ${id}`;
  }

  /** active → revoked; false when it is unknown in this org or not active any more */
  async revoke(id: Id, orgId: Id): Promise<boolean> {
    const rows = await this.#db`
      UPDATE runner_pairing_tokens SET revoked_at = now()
      WHERE id = ${id} AND org_id = ${orgId} AND used_at IS NULL AND revoked_at IS NULL RETURNING id`;
    return rows.length === 1;
  }

  async cleanup(): Promise<void> {
    await this.#db`DELETE FROM runner_pairing_tokens WHERE expires_at < now() - interval '30 days'`;
  }
}
