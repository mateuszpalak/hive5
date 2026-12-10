import { TAILSCALE_APP_SLUG, type Id, type TailscaleCapability, type TailscaleService, type TailscaleStatus } from '@hive/contracts';
import { createSecretBox, HttpError, sm, type ModuleContext } from '../../sdk.ts';
import { TailscaleApiError, TailscaleClient, tailscaleCredentialSchema, type TailscaleCredential } from './client.ts';
import { TailscaleRepo, type IntegrationRow } from './repo.ts';

export const MODULE_ID = 'tailscale';

export type ApiStep = 'connect' | 'devices' | 'auth_key';

export const moduleOff = () => new HttpError(404, 'module_off', sm('moduleOff', { module: MODULE_ID }), { module: MODULE_ID });
const notConnected = () => new HttpError(409, 'tailscale_not_connected', sm('tailscaleNotConnected'));
const notInstalled = () => new HttpError(409, 'tailscale_not_installed', sm('tailscaleNotInstalled'));

function apiFailure(err: TailscaleApiError, during: ApiStep): HttpError {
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

export interface Connection {
  row: IntegrationRow;
  cred: TailscaleCredential;
}

export interface TailscaleIntegration extends TailscaleService {
  repo: TailscaleRepo;
  client: TailscaleClient;
  seal(cred: TailscaleCredential): string;
  isOn(orgId: Id): Promise<boolean>;
  installed(orgId: Id): Promise<boolean>;
  assertInstalled(orgId: Id): Promise<void>;
  statusOf(row: IntegrationRow | null): TailscaleStatus;
  connection(orgId: Id): Promise<Connection>;
  cacheKey(row: IntegrationRow): string;
  upstream<T>(orgId: Id, during: ApiStep, call: () => Promise<T>): Promise<T>;
}

export function createTailscaleIntegration(ctx: ModuleContext): TailscaleIntegration {
  const repo = new TailscaleRepo(ctx.db);
  const box = createSecretBox(ctx.config.sessionSecret, 'hive-runner-tailscale', { kind: 'sha256-bare' });
  const client = new TailscaleClient({ fetch: () => globalThis.fetch });

  async function isOn(orgId: Id): Promise<boolean> {
    return (await ctx.services.optional('modules')?.isEnabled(orgId, MODULE_ID)) ?? true;
  }

  async function installed(orgId: Id): Promise<boolean> {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return false;
    try {
      const item = await marketplace.getInstalledItem({ orgId, kind: 'app', slug: TAILSCALE_APP_SLUG });
      return !!item && item.installation.enabled;
    } catch (err) {
      ctx.log.warn({ err, orgId }, 'tailscale: marketplace lookup failed');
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

  async function connection(orgId: Id): Promise<Connection> {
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

  async function upstream<T>(orgId: Id, during: ApiStep, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (!(err instanceof TailscaleApiError)) throw err;
      ctx.log.info({ orgId, during, failure: err.failure, status: err.status }, 'Tailscale API call failed');
      throw apiFailure(err, during);
    }
  }

  return {
    repo,
    client,
    seal: (cred) => box.seal(JSON.stringify(cred)),
    isOn,
    installed,
    assertInstalled,
    statusOf,
    connection,
    cacheKey,
    upstream,
    async createAuthKey({ orgId, userId, ip, tags, expiryMinutes }) {
      if (!(await isOn(orgId))) throw moduleOff();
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
}
