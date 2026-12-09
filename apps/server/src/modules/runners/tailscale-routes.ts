import { randomUUID } from 'node:crypto';
import {
  TAILSCALE_APP_SLUG,
  tailscaleAuthKeyBodySchema,
  tailscaleConnectBodySchema,
  type Id,
  type IsoDate,
  type TailscaleAuthKeyCreated,
  type TailscaleAuthKind,
  type TailscaleCapability,
  type TailscaleDevicesResponse,
  type TailscaleStatus,
} from '@hive/contracts';
import { HttpError, sm, type ModuleContext, type Queryable } from '../../sdk.ts';
import { TokenBox } from './pairing.ts';
import { scopesAllowAuthKeys, TailscaleApiError, TailscaleClient, tailscaleCredentialSchema, type TailscaleCredential } from './tailscale.ts';

/**
 * PLQ-532 (D51): the org's Tailscale integration (opt-in; no row = off). Org admins only.
 *
 *   GET    /api/runners/tailscale             status, never a secret
 *   PUT    /api/runners/tailscale             connect / replace {kind: 'oauth' | 'api_key', …, tailnet?, authKeys?}
 *   DELETE /api/runners/tailscale             disconnect (deletes the sealed secret)
 *   GET    /api/runners/tailscale/devices     the tailnet's machines
 *   POST   /api/runners/tailscale/auth-keys   {tags?, expiryMinutes?} → a one-time auth key, shown once
 *
 * PLQ-637 (D86): the integration is the Marketplace item `app:tailscale` (built in, no plugin code,
 * admins only install it). Without an enabled installation the status says `installed: false` and
 * PUT, devices, auth keys and the install command's auth key refuse (`tailscale_not_installed`);
 * DELETE still deletes. Uninstalling the item disconnects (deletes the sealed secret). Orgs that
 * connected before PLQ-637 get the installation once on start (actor: whoever connected it).
 */

interface IntegrationRow {
  orgId: Id;
  authKind: TailscaleAuthKind;
  tailnet: string;
  secretEnc: string;
  scopes: string[];
  authKeys: boolean;
  connectedBy: Id | null;
  connectedAt: IsoDate;
  updatedAt: IsoDate;
  verifiedAt: IsoDate | null;
}

class TailscaleRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }
  async get(orgId: Id): Promise<IntegrationRow | null> {
    const [row] = await this.#db<IntegrationRow[]>`SELECT * FROM runner_tailscale_integrations WHERE org_id = ${orgId}`;
    return row ?? null;
  }
  async upsert(input: { orgId: Id; authKind: TailscaleAuthKind; tailnet: string; secretEnc: string; scopes: string[]; authKeys: boolean; userId: Id }): Promise<IntegrationRow> {
    const [row] = await this.#db<IntegrationRow[]>`
      INSERT INTO runner_tailscale_integrations (org_id, auth_kind, tailnet, secret_enc, scopes, auth_keys, connected_by, verified_at)
      VALUES (${input.orgId}, ${input.authKind}, ${input.tailnet}, ${input.secretEnc}, ${input.scopes}::text[], ${input.authKeys}, ${input.userId}, now())
      ON CONFLICT (org_id) DO UPDATE SET
        auth_kind = EXCLUDED.auth_kind, tailnet = EXCLUDED.tailnet, secret_enc = EXCLUDED.secret_enc, scopes = EXCLUDED.scopes,
        auth_keys = EXCLUDED.auth_keys, connected_by = EXCLUDED.connected_by, connected_at = now(), updated_at = now(), verified_at = now()
      RETURNING *`;
    return row!;
  }
  /** connected orgs and who connected them (the PLQ-637 backfill) */
  async connectedOrgs(): Promise<{ orgId: Id; connectedBy: Id | null }[]> {
    return this.#db<{ orgId: Id; connectedBy: Id | null }[]>`SELECT org_id, connected_by FROM runner_tailscale_integrations ORDER BY connected_at`;
  }
  async remove(orgId: Id): Promise<boolean> {
    const rows = await this.#db`DELETE FROM runner_tailscale_integrations WHERE org_id = ${orgId} RETURNING org_id`;
    return rows.length === 1;
  }
}

export interface TailscaleIntegration {
  /**
   * Mint a one-time auth key for the org (audited). Throws `HttpError` with a `tailscale_*` code
   * when the integration is off, cannot mint keys or Tailscale refuses.
   */
  createAuthKey(input: { orgId: Id; userId: Id; ip: string | null; tags: string[]; expiryMinutes: number }): Promise<TailscaleAuthKeyCreated>;
  /** best effort: delete a minted key that was not handed out */
  discardAuthKey(orgId: Id, keyId: string): Promise<void>;
}

const notConnected = () => new HttpError(409, 'tailscale_not_connected', sm('tailscaleNotConnected'));
const notInstalled = () => new HttpError(409, 'tailscale_not_installed', sm('tailscaleNotInstalled'));

/** Tailscale's failure → a closed error code (D24); never the upstream body. */
function apiFailure(err: TailscaleApiError, during: 'connect' | 'devices' | 'auth_key'): HttpError {
  switch (err.failure) {
    case 'auth':
      return new HttpError(422, 'tailscale_auth_failed', sm('tailscaleAuthFailed'));
    case 'forbidden':
      return during === 'auth_key' ? new HttpError(422, 'tailscale_scope_missing', sm('tailscaleAuthKeyRefused')) : new HttpError(422, 'tailscale_scope_missing', sm('tailscaleDevicesScopeMissing'));
    case 'rejected':
      return during === 'auth_key' ? new HttpError(422, 'tailscale_scope_missing', sm('tailscaleAuthKeyRefused')) : new HttpError(422, 'tailscale_auth_failed', sm('tailscaleAuthFailed'));
    case 'unavailable':
      return new HttpError(502, 'tailscale_unavailable', sm('tailscaleUnavailable'));
    default: {
      const never: never = err.failure;
      return never;
    }
  }
}

export function registerTailscale(ctx: ModuleContext): TailscaleIntegration {
  const repo = new TailscaleRepo(ctx.db);
  const box = new TokenBox(ctx.config.sessionSecret, 'hive-runner-tailscale');
  // resolved at call time so tests can `vi.stubGlobal('fetch', …)`; only api.tailscale.com is called
  const client = new TailscaleClient({ fetch: () => globalThis.fetch });
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };

  /**
   * PLQ-637: the org has the Tailscale Marketplace item installed and turned on. No marketplace
   * module (or a failed lookup) counts as not installed: the integration stays off by default (D51).
   */
  async function installed(orgId: Id): Promise<boolean> {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return false;
    try {
      const item = await marketplace.getInstalledItem({ orgId, kind: 'app', slug: TAILSCALE_APP_SLUG });
      return !!item && item.installation.enabled;
    } catch (err) {
      ctx.log.warn({ err, orgId }, 'runners/tailscale: marketplace lookup failed');
      return false;
    }
  }
  async function assertInstalled(orgId: Id): Promise<void> {
    if (!(await installed(orgId))) throw notInstalled();
  }

  const cacheKey = (row: IntegrationRow) => `${row.orgId}:${new Date(row.updatedAt).getTime()}`;

  function credentialOf(row: IntegrationRow): TailscaleCredential | null {
    try {
      const parsed = tailscaleCredentialSchema.safeParse(JSON.parse(box.open(row.secretEnc)));
      return parsed.success && parsed.data.kind === row.authKind ? parsed.data : null;
    } catch {
      return null;
    }
  }

  function statusOf(row: IntegrationRow | null): TailscaleStatus {
    if (!row) return { connected: false, installed: true };
    const capabilities: TailscaleCapability[] = [];
    if (row.verifiedAt) capabilities.push('devices:read');
    if (row.authKeys) capabilities.push('auth_keys');
    return {
      connected: true,
      installed: true,
      authKind: row.authKind,
      tailnet: row.tailnet,
      scopes: row.scopes,
      capabilities,
      secretReadable: credentialOf(row) !== null,
      connectedBy: row.connectedBy,
      connectedAt: row.connectedAt,
      updatedAt: row.updatedAt,
      verifiedAt: row.verifiedAt,
    };
  }

  /** the stored connection with an opened credential, or a `tailscale_not_installed` / `tailscale_not_connected` error */
  async function connection(orgId: Id): Promise<{ row: IntegrationRow; cred: TailscaleCredential }> {
    await assertInstalled(orgId);
    const row = await repo.get(orgId);
    if (!row) throw notConnected();
    const cred = credentialOf(row);
    if (!cred) {
      ctx.log.warn({ orgId }, 'stored Tailscale credentials cannot be opened (SESSION_SECRET changed?)');
      throw new HttpError(409, 'tailscale_not_connected', sm('tailscaleSecretUnreadable'));
    }
    return { row, cred };
  }

  async function upstream<T>(orgId: Id, during: 'connect' | 'devices' | 'auth_key', call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (!(err instanceof TailscaleApiError)) throw err;
      // the message names the call, the failure and the status only: no credential, no body
      ctx.log.info({ orgId, during, failure: err.failure, status: err.status }, 'Tailscale API call failed');
      throw apiFailure(err, during);
    }
  }

  ctx.app.get('/tailscale', admin, async (req): Promise<TailscaleStatus> => {
    const orgId = ctx.auth.org(req).id;
    if (!(await installed(orgId))) return { connected: false, installed: false };
    return statusOf(await repo.get(orgId));
  });

  ctx.app.put('/tailscale', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<TailscaleStatus> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = tailscaleConnectBodySchema.parse(req.body ?? {});
    await assertInstalled(org.id);
    const cred: TailscaleCredential = body.kind === 'oauth' ? { kind: 'oauth', clientId: body.clientId, clientSecret: body.clientSecret } : { kind: 'api_key', apiKey: body.apiKey };
    // a throwaway cache key: the token of an unsaved credential is never reused
    const probeKey = `${org.id}:probe-${randomUUID()}`;
    const verified = await upstream(org.id, 'connect', () => client.verify(probeKey, cred, body.tailnet));
    client.forget(org.id);
    const scopes = verified.scopes ?? [];
    if (body.authKeys && verified.scopes !== null && !scopesAllowAuthKeys(verified.scopes)) {
      throw new HttpError(422, 'tailscale_scope_missing', sm('tailscaleAuthKeysScopeMissing'));
    }
    const row = await repo.upsert({ orgId: org.id, authKind: body.kind, tailnet: body.tailnet, secretEnc: box.seal(JSON.stringify(cred)), scopes, authKeys: body.authKeys, userId: user.id });
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'runner.tailscale.connected',
      data: { authKind: body.kind, tailnet: body.tailnet, authKeys: body.authKeys, scopes, devices: verified.devices.devices.length },
      ip: req.ip ?? null,
    });
    return statusOf(row);
  });

  ctx.app.delete('/tailscale', admin, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const removed = await repo.remove(org.id);
    client.forget(org.id);
    if (removed) await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.tailscale.disconnected', ip: req.ip ?? null });
    return reply.status(204).send();
  });

  ctx.app.get('/tailscale/devices', { ...admin, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<TailscaleDevicesResponse> => {
    const org = ctx.auth.org(req);
    const { row, cred } = await connection(org.id);
    return upstream(org.id, 'devices', () => client.listDevices(cacheKey(row), cred, row.tailnet));
  });

  const integration: TailscaleIntegration = {
    async createAuthKey({ orgId, userId, ip, tags, expiryMinutes }) {
      const { row, cred } = await connection(orgId);
      if (!row.authKeys) throw new HttpError(409, 'tailscale_scope_missing', sm('tailscaleAuthKeysOff'));
      const created = await upstream(orgId, 'auth_key', () => client.createAuthKey(cacheKey(row), cred, row.tailnet, { tags, expirySeconds: expiryMinutes * 60 }));
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: userId },
        action: 'runner.tailscale.auth_key_created',
        target: created.id,
        data: { tags: created.tags, expiresAt: created.expiresAt },
        ip,
      });
      return created;
    },
    async discardAuthKey(orgId, keyId) {
      try {
        const { row, cred } = await connection(orgId);
        await client.deleteAuthKey(cacheKey(row), cred, row.tailnet, keyId);
      } catch (err) {
        ctx.log.warn({ orgId, keyId, failure: err instanceof TailscaleApiError ? err.failure : 'error' }, 'could not delete an unused Tailscale auth key; it expires on its own');
      }
    },
  };

  ctx.app.post('/tailscale/auth-keys', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<TailscaleAuthKeyCreated> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = tailscaleAuthKeyBodySchema.parse(req.body ?? {});
    const created = await integration.createAuthKey({ orgId: org.id, userId: user.id, ip: req.ip ?? null, tags: body.tags, expiryMinutes: body.expiryMinutes });
    reply.status(201).header('cache-control', 'no-store');
    return created;
  });

  // PLQ-637: uninstalling the Marketplace item disconnects (the sealed secret is deleted, as DELETE does)
  ctx.bus.on('marketplace.uninstalled', async ({ orgId, kind, slug }) => {
    if (kind !== 'app' || slug !== TAILSCALE_APP_SLUG) return;
    const removed = await repo.remove(orgId);
    client.forget(orgId);
    if (removed) await ctx.audit({ orgId, actor: { kind: 'system' }, action: 'runner.tailscale.disconnected', data: { reason: 'marketplace.uninstall' } });
  });

  // PLQ-637: orgs connected before the integration came from the Marketplace get the installation,
  // so nothing they set up disappears. Idempotent: an installed org is skipped. The actor is the
  // admin who connected it (else an owner of the org).
  ctx.onReady(async () => {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return;
    for (const { orgId, connectedBy } of await repo.connectedOrgs()) {
      try {
        if (await marketplace.getInstalledItem({ orgId, kind: 'app', slug: TAILSCALE_APP_SLUG })) continue;
        const actingUserId = connectedBy ?? (await ctx.identity.listMembers(orgId)).find((m) => m.role === 'owner')?.userId;
        if (!actingUserId) {
          ctx.log.warn({ orgId }, 'runners/tailscale: no one to install the Tailscale item as; an admin installs it from the Marketplace');
          continue;
        }
        await marketplace.install({ orgId, kind: 'app', slug: TAILSCALE_APP_SLUG, actingUserId });
        ctx.log.info({ orgId }, 'runners/tailscale: installed the Tailscale item for an org that was already connected');
      } catch (err) {
        ctx.log.warn({ err, orgId }, 'runners/tailscale: could not install the Tailscale item for a connected org');
      }
    }
  });

  return integration;
}
