import {
  DEFAULT_DEVICE_SANDBOX,
  deviceIntegrationSettingsSchema,
  deviceSandboxSettingsSchema,
  type Device,
  type DeviceIntegrationSettings,
  type DeviceProviderReport,
  type DeviceSandboxSettings,
  type DeviceWorkspaceSettings,
  type ExternalWorkspaceSource,
  type Id,
} from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

interface DeviceRow {
  id: Id;
  orgId: Id;
  ownerId: Id;
  ownerName: string | null;
  name: string;
  os: string;
  runnerVersion: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  sharedWith: Id[] | null;
  myDevice: boolean;
  /** `runner_devices.integrations` (migration 811): switches per external workspace tool */
  integrations: unknown;
  /** `runner_devices.sandbox` (migration 813): the owner's sandbox settings; null = the default */
  sandbox: unknown;
}

/** PLQ-576: one provider login as stored in `runner_devices.provider_logins` */
export interface StoredProviderLogin {
  loggedIn: boolean | null;
  email?: string;
  plan?: string;
  error?: string;
  checkedAt: string;
}

/** the stored sandbox settings; missing or unreadable = the default (on, no extra paths: D53) */
export function toSandbox(raw: unknown): DeviceSandboxSettings {
  if (raw === null || raw === undefined) return DEFAULT_DEVICE_SANDBOX;
  const parsed = deviceSandboxSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_DEVICE_SANDBOX;
}

/** the stored switches, every known tool present (a missing or unreadable one = off) */
export function toIntegrations(raw: unknown): Required<DeviceIntegrationSettings> {
  const parsed = deviceIntegrationSettingsSchema.safeParse(raw ?? {});
  const stored = parsed.success ? parsed.data : {};
  const off = { export: false, import: false };
  return { herdr: stored.herdr ?? off, orca: stored.orca ?? off, rex: stored.rex ?? off };
}

const SELECT = `
  SELECT d.id, d.org_id, d.owner_id, u.name AS owner_name, d.name, d.os, d.runner_version, d.created_at, d.last_seen_at, d.revoked_at, d.my_device, d.integrations, d.sandbox,
         coalesce((SELECT array_agg(s.user_id ORDER BY s.created_at) FROM runner_device_shares s WHERE s.device_id = d.id), '{}') AS shared_with
  FROM runner_devices d JOIN users u ON u.id = d.owner_id`;

export function toDevice(row: DeviceRow, online: boolean): Device {
  const integrations = toIntegrations(row.integrations);
  return {
    id: row.id,
    orgId: row.orgId,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    name: row.name,
    os: row.os,
    online,
    sharedWith: row.sharedWith ?? [],
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
    runnerVersion: row.runnerVersion,
    myDevice: row.myDevice !== false,
    integrations,
    herdr: integrations.herdr,
    sandbox: toSandbox(row.sandbox),
  };
}

export type DeviceRecord = Omit<Device, 'online'>;

export class DevicesRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async insert(input: { orgId: Id; ownerId: Id; name: string; os: string; tokenHash: string; myDevice?: boolean }): Promise<DeviceRecord> {
    const [row] = await this.#db<{ id: Id }[]>`
      INSERT INTO runner_devices (org_id, owner_id, name, os, token_hash, my_device)
      VALUES (${input.orgId}, ${input.ownerId}, ${input.name}, ${input.os}, ${input.tokenHash}, ${input.myDevice ?? true}) RETURNING id`;
    return (await this.get(row!.id))!;
  }

  async get(id: Id): Promise<DeviceRecord | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.id = $1`, [id]);
    return rows[0] ? toDevice(rows[0], false) : null;
  }

  async byTokenHash(hash: string): Promise<DeviceRecord | null> {
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.token_hash = $1 AND d.revoked_at IS NULL`, [hash]);
    return rows[0] ? toDevice(rows[0], false) : null;
  }

  /**
   * devices a user may see: their own; admins: every device of the org. D60 (c1): a share no
   * longer lets anyone run on (or see) another person's device; the rows stay, unused.
   */
  async listVisible(orgId: Id, userId: Id, admin: boolean): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(
      `${SELECT} WHERE d.org_id = $1 AND d.revoked_at IS NULL AND ($3::boolean OR d.owner_id = $2)
       ORDER BY d.owner_id = $2 DESC, d.created_at`,
      [orgId, userId, admin],
    );
    return rows.map((r) => toDevice(r, false));
  }

  /** D60 (c1): the devices a user may run on: only their own, most recently seen first */
  async ownIn(orgId: Id, userId: Id): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(
      `${SELECT} WHERE d.org_id = $1 AND d.revoked_at IS NULL AND d.owner_id = $2
       ORDER BY d.last_seen_at DESC NULLS LAST, d.created_at`,
      [orgId, userId],
    );
    return rows.map((r) => toDevice(r, false));
  }

  /** D60 (d1): the person's preferred device in the org (null = none, or it was revoked) */
  async preferred(orgId: Id, userId: Id): Promise<Id | null> {
    const [row] = await this.#db<{ deviceId: Id }[]>`
      SELECT p.device_id FROM runner_preferred_devices p JOIN runner_devices d ON d.id = p.device_id
      WHERE p.org_id = ${orgId} AND p.user_id = ${userId} AND d.revoked_at IS NULL AND d.owner_id = ${userId}`;
    return row?.deviceId ?? null;
  }

  /** D60 (d1): set or clear the preferred device (the caller checked it is the person's own) */
  async setPreferred(orgId: Id, userId: Id, deviceId: Id | null): Promise<void> {
    if (!deviceId) {
      await this.#db`DELETE FROM runner_preferred_devices WHERE org_id = ${orgId} AND user_id = ${userId}`;
      return;
    }
    await this.#db`
      INSERT INTO runner_preferred_devices (org_id, user_id, device_id) VALUES (${orgId}, ${userId}, ${deviceId})
      ON CONFLICT (org_id, user_id) DO UPDATE SET device_id = excluded.device_id, updated_at = now()`;
  }

  /** a person's devices in every org (not revoked) */
  async ownedBy(userId: Id): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.owner_id = $1 AND d.revoked_at IS NULL`, [userId]);
    return rows.map((r) => toDevice(r, false));
  }

  /** every device of an org (not revoked) */
  async ofOrg(orgId: Id): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.org_id = $1 AND d.revoked_at IS NULL`, [orgId]);
    return rows.map((r) => toDevice(r, false));
  }

  async rename(id: Id, name: string): Promise<void> {
    await this.#db`UPDATE runner_devices SET name = ${name} WHERE id = ${id}`;
  }

  async setMyDevice(id: Id, myDevice: boolean): Promise<void> {
    await this.#db`UPDATE runner_devices SET my_device = ${myDevice} WHERE id = ${id}`;
  }

  /** PLQ-554: the owner's sandbox switch and extra paths (already validated) */
  async setSandbox(id: Id, settings: DeviceSandboxSettings): Promise<void> {
    const value = { enabled: settings.enabled, paths: settings.paths.map((p) => ({ path: p.path, access: p.access })) };
    await this.#db`UPDATE runner_devices SET sandbox = ${this.#db.json(value as never)} WHERE id = ${id}`;
  }

  /** store one tool's switches; the other tools' stay as they are */
  async setIntegration(id: Id, source: ExternalWorkspaceSource, settings: DeviceWorkspaceSettings): Promise<void> {
    const value = { export: settings.export, import: settings.import };
    await this.#db`UPDATE runner_devices SET integrations = integrations || ${this.#db.json({ [source]: value } as never)} WHERE id = ${id}`;
  }

  /** PLQ-576: what the device reported about its provider logins (merged per provider) */
  async setProviderLogins(id: Id, reports: DeviceProviderReport[]): Promise<void> {
    if (!reports.length) return;
    const checkedAt = new Date().toISOString();
    const value = Object.fromEntries(
      reports.map((r) => [r.id, { loggedIn: r.loggedIn, ...(r.email ? { email: r.email } : {}), ...(r.plan ? { plan: r.plan } : {}), ...(r.error ? { error: r.error } : {}), checkedAt }]),
    );
    await this.#db`UPDATE runner_devices SET provider_logins = coalesce(provider_logins, '{}'::jsonb) || ${this.#db.json(value as never)} WHERE id = ${id}`;
  }

  /** PLQ-576: a person's own devices (every org, not revoked) with their reported provider logins */
  async providerLoginsOf(userId: Id): Promise<{ id: Id; name: string; providerLogins: Record<string, StoredProviderLogin> | null }[]> {
    return this.#db<{ id: Id; name: string; providerLogins: Record<string, StoredProviderLogin> | null }[]>`
      SELECT id, name, provider_logins FROM runner_devices WHERE owner_id = ${userId} AND revoked_at IS NULL ORDER BY last_seen_at DESC NULLS LAST, created_at`;
  }

  async touch(id: Id, info: { runnerVersion?: string | undefined; os?: string | undefined }): Promise<void> {
    await this.#db`
      UPDATE runner_devices SET last_seen_at = now(),
        runner_version = coalesce(${info.runnerVersion ?? null}, runner_version),
        os = CASE WHEN ${info.os ?? ''} <> '' THEN ${info.os ?? ''} ELSE os END
      WHERE id = ${id}`;
  }

  async touchVersion(id: Id, runnerVersion: string): Promise<void> {
    await this.#db`UPDATE runner_devices SET runner_version = ${runnerVersion} WHERE id = ${id}`;
  }

  async revoke(id: Id): Promise<void> {
    await this.#db`UPDATE runner_devices SET revoked_at = now() WHERE id = ${id} AND revoked_at IS NULL`;
  }

  async share(id: Id, userId: Id, by: Id): Promise<void> {
    await this.#db`INSERT INTO runner_device_shares (device_id, user_id, created_by) VALUES (${id}, ${userId}, ${by}) ON CONFLICT DO NOTHING`;
  }

  async unshare(id: Id, userId: Id): Promise<void> {
    await this.#db`DELETE FROM runner_device_shares WHERE device_id = ${id} AND user_id = ${userId}`;
  }
}
