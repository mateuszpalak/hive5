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
  isUuid,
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
  integrations: unknown;
  sandbox: unknown;
  automaticUpdates: boolean;
}

export interface StoredProviderLogin {
  loggedIn: boolean | null;
  email?: string;
  plan?: string;
  error?: string;
  checkedAt: string;
}

export function toSandbox(raw: unknown): DeviceSandboxSettings {
  if (raw === null || raw === undefined) return DEFAULT_DEVICE_SANDBOX;
  const parsed = deviceSandboxSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_DEVICE_SANDBOX;
}

const TOOL_OFF: DeviceWorkspaceSettings = { export: false, import: false };
export const ALL_TOOLS_OFF: Required<DeviceIntegrationSettings> = { herdr: TOOL_OFF, orca: TOOL_OFF, rex: TOOL_OFF };

export function toIntegrations(raw: unknown): Required<DeviceIntegrationSettings> {
  const parsed = deviceIntegrationSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? { ...ALL_TOOLS_OFF, ...parsed.data } : ALL_TOOLS_OFF;
}

const SELECT = `
  SELECT d.id, d.org_id, d.owner_id, u.name AS owner_name, d.name, d.os, d.runner_version, d.created_at, d.last_seen_at, d.revoked_at, d.my_device, d.integrations, d.sandbox, d.automatic_updates,
         coalesce((SELECT array_agg(s.user_id ORDER BY s.created_at) FROM runner_device_shares s WHERE s.device_id = d.id), '{}') AS shared_with
  FROM runner_devices d JOIN users u ON u.id = d.owner_id`;

export function toDevice(row: DeviceRow, online: boolean): Device & { automaticUpdates: boolean } {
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
    automaticUpdates: row.automaticUpdates,
  };
}

export type DeviceRecord = Omit<Device, 'online' | 'update'> & { automaticUpdates: boolean };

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
    if (!isUuid(id)) return null;
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.id = $1`, [id]);
    return rows[0] ? toDevice(rows[0], false) : null;
  }

  async byTokenHash(hash: string): Promise<DeviceRecord | null> {
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.token_hash = $1 AND d.revoked_at IS NULL`, [hash]);
    return rows[0] ? toDevice(rows[0], false) : null;
  }

  async listVisible(orgId: Id, userId: Id, admin: boolean): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(
      `${SELECT} WHERE d.org_id = $1 AND d.revoked_at IS NULL AND ($3::boolean OR d.owner_id = $2)
       ORDER BY d.owner_id = $2 DESC, d.created_at`,
      [orgId, userId, admin],
    );
    return rows.map((r) => toDevice(r, false));
  }

  async ownIn(orgId: Id, userId: Id): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(
      `${SELECT} WHERE d.org_id = $1 AND d.revoked_at IS NULL AND d.owner_id = $2
       ORDER BY d.last_seen_at DESC NULLS LAST, d.created_at`,
      [orgId, userId],
    );
    return rows.map((r) => toDevice(r, false));
  }

  async preferred(orgId: Id, userId: Id): Promise<Id | null> {
    const [row] = await this.#db<{ deviceId: Id }[]>`
      SELECT p.device_id FROM runner_preferred_devices p JOIN runner_devices d ON d.id = p.device_id
      WHERE p.org_id = ${orgId} AND p.user_id = ${userId} AND d.revoked_at IS NULL AND d.owner_id = ${userId}`;
    return row?.deviceId ?? null;
  }

  async setPreferred(orgId: Id, userId: Id, deviceId: Id | null): Promise<void> {
    if (!deviceId) {
      await this.#db`DELETE FROM runner_preferred_devices WHERE org_id = ${orgId} AND user_id = ${userId}`;
      return;
    }
    await this.#db`
      INSERT INTO runner_preferred_devices (org_id, user_id, device_id) VALUES (${orgId}, ${userId}, ${deviceId})
      ON CONFLICT (org_id, user_id) DO UPDATE SET device_id = excluded.device_id, updated_at = now()`;
  }

  async ownedBy(userId: Id): Promise<DeviceRecord[]> {
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.owner_id = $1 AND d.revoked_at IS NULL`, [userId]);
    return rows.map((r) => toDevice(r, false));
  }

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

  async setAutomaticUpdates(id: Id, automatic: boolean): Promise<void> {
    await this.#db`UPDATE runner_devices SET automatic_updates = ${automatic} WHERE id = ${id}`;
  }

  async withAutomaticUpdates(ids: Id[]): Promise<DeviceRecord[]> {
    if (!ids.length) return [];
    const rows = await this.#db.unsafe<DeviceRow[]>(`${SELECT} WHERE d.id = ANY($1::uuid[]) AND d.automatic_updates AND d.revoked_at IS NULL`, [ids]);
    return rows.map((r) => toDevice(r, false));
  }

  async setSandbox(id: Id, settings: DeviceSandboxSettings): Promise<void> {
    const value = { enabled: settings.enabled, paths: settings.paths.map((p) => ({ path: p.path, access: p.access })) };
    await this.#db`UPDATE runner_devices SET sandbox = ${this.#db.json(value as never)} WHERE id = ${id}`;
  }

  async setIntegration(id: Id, source: ExternalWorkspaceSource, settings: DeviceWorkspaceSettings): Promise<void> {
    const value = { export: settings.export, import: settings.import };
    await this.#db`UPDATE runner_devices SET integrations = integrations || ${this.#db.json({ [source]: value } as never)} WHERE id = ${id}`;
  }

  async setProviderLogins(id: Id, reports: DeviceProviderReport[]): Promise<void> {
    if (!reports.length) return;
    const checkedAt = new Date().toISOString();
    const value = Object.fromEntries(
      reports.map((r) => [r.id, { loggedIn: r.loggedIn, ...(r.email ? { email: r.email } : {}), ...(r.plan ? { plan: r.plan } : {}), ...(r.error ? { error: r.error } : {}), checkedAt }]),
    );
    await this.#db`UPDATE runner_devices SET provider_logins = coalesce(provider_logins, '{}'::jsonb) || ${this.#db.json(value as never)} WHERE id = ${id}`;
  }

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

  async revokeOwnedIn(orgId: Id, ownerId: Id): Promise<Id[]> {
    const rows = await this.#db<{ id: Id }[]>`
      UPDATE runner_devices SET revoked_at = now() WHERE org_id = ${orgId} AND owner_id = ${ownerId} AND revoked_at IS NULL RETURNING id`;
    return rows.map((r) => r.id);
  }

  async withActiveOwner(ids: Id[]): Promise<Set<Id>> {
    if (!ids.length) return new Set();
    const rows = await this.#db<{ id: Id }[]>`
      SELECT d.id FROM runner_devices d
      JOIN org_members m ON m.org_id = d.org_id AND m.user_id = d.owner_id
      JOIN users u ON u.id = d.owner_id
      WHERE d.id = ANY(${ids}::uuid[]) AND d.revoked_at IS NULL AND u.disabled_at IS NULL`;
    return new Set(rows.map((r) => r.id));
  }

  async share(id: Id, userId: Id, by: Id): Promise<void> {
    await this.#db`INSERT INTO runner_device_shares (device_id, user_id, created_by) VALUES (${id}, ${userId}, ${by}) ON CONFLICT DO NOTHING`;
  }

  async unshare(id: Id, userId: Id): Promise<void> {
    await this.#db`DELETE FROM runner_device_shares WHERE device_id = ${id} AND user_id = ${userId}`;
  }
}
