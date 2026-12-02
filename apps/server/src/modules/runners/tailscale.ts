import { isIP } from 'node:net';
import { z } from 'zod';
import {
  TAILSCALE_API_ORIGIN,
  TAILSCALE_AUTH_KEY_RE,
  TAILSCALE_DEVICES_MAX,
  TAILSCALE_TAG_RE,
  type TailscaleAuthKeyCreated,
  type TailscaleDevice,
  type TailscaleDevicesResponse,
} from '@hive/contracts';

/**
 * PLQ-532 (D51): a small client for the Tailscale API v2. It only ever calls the fixed origin
 * `https://api.tailscale.com` (redirects are refused), reads at most `MAX_BODY_BYTES` of an
 * answer, validates it with zod and never puts a credential, a token or an upstream body into an
 * error. `fetch` is injected (tests use a fake; no network).
 */

export type TailscaleCredential = { kind: 'oauth'; clientId: string; clientSecret: string } | { kind: 'api_key'; apiKey: string };

export const tailscaleCredentialSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('oauth'), clientId: z.string().min(1).max(200), clientSecret: z.string().min(1).max(300) }),
  z.strictObject({ kind: z.literal('api_key'), apiKey: z.string().min(1).max(300) }),
]);

/**
 * Why a call failed: `auth` (401: wrong or revoked credentials), `forbidden` (403: the credential
 * lacks a scope or a tag), `rejected` (400 / 404 / 422: e.g. an unknown tailnet or a tag the client
 * does not own), `unavailable` (network, timeout, 429, 5xx or an answer that does not validate).
 */
export type TailscaleFailure = 'auth' | 'forbidden' | 'rejected' | 'unavailable';

export class TailscaleApiError extends Error {
  override name = 'TailscaleApiError';
  readonly failure: TailscaleFailure;
  /** the HTTP status (null for a network error or an invalid answer) */
  readonly status: number | null;
  constructor(failure: TailscaleFailure, status: number | null, what: string) {
    super(`Tailscale API ${what}: ${failure}${status !== null ? ` (HTTP ${status})` : ''}`);
    this.failure = failure;
    this.status = status;
  }
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
/** refresh an OAuth access token this long before Tailscale says it expires */
const TOKEN_EXPIRY_SKEW_MS = 60_000;
const SCOPE_RE = /^[a-z_]+(?::[a-z_]+){0,3}$/;

/** scopes that let a credential list devices (current and legacy names) */
const DEVICE_READ_SCOPES = new Set(['devices:core:read', 'devices:core', 'devices:read', 'devices', 'all:read', 'all']);
const AUTH_KEY_SCOPES = new Set(['auth_keys', 'all']);

export const scopesAllowDevices = (scopes: readonly string[]) => scopes.some((s) => DEVICE_READ_SCOPES.has(s));
export const scopesAllowAuthKeys = (scopes: readonly string[]) => scopes.some((s) => AUTH_KEY_SCOPES.has(s));

const tokenResponseSchema = z.object({
  access_token: z.string().min(1).max(4096),
  expires_in: z
    .number()
    .int()
    .positive()
    .max(86_400 * 30)
    .optional(),
  scope: z.string().max(2000).optional(),
});

const upstreamDeviceSchema = z.object({
  id: z.string().max(100).optional(),
  nodeId: z.string().max(100).optional(),
  name: z.string().max(255).optional(),
  hostname: z.string().max(255).optional(),
  addresses: z.array(z.string().max(64)).max(32).optional(),
  os: z.string().max(64).optional(),
  lastSeen: z.string().max(64).optional(),
  connectedToControl: z.boolean().optional(),
  tags: z.array(z.string().max(100)).max(64).optional(),
  authorized: z.boolean().optional(),
});

const devicesResponseSchema = z.object({ devices: z.array(z.unknown()).max(100_000) });

const authKeyResponseSchema = z.object({
  id: z.string().min(1).max(100),
  key: z.string().regex(TAILSCALE_AUTH_KEY_RE),
  expires: z.string().max(64).optional(),
});

const isoOrNull = (v: string | undefined): string | null => {
  if (!v) return null;
  const t = Date.parse(v);
  // Tailscale reports never-seen machines with the zero time
  return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
};

const printable = (v: string | undefined, max: number): string | null => {
  // eslint-disable-next-line no-control-regex
  const s = v?.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return s ? s.slice(0, max) : null;
};

/** One upstream device → the wire shape, or null when it has no usable id. */
export function toTailscaleDevice(raw: unknown): TailscaleDevice | null {
  const parsed = upstreamDeviceSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  const id = printable(d.nodeId ?? d.id, 100);
  if (!id) return null;
  const fqdn = printable(d.name, 255)?.replace(/\.$/, '') ?? null;
  const hostname = printable(d.hostname, 255);
  const name = (fqdn ? fqdn.split('.')[0] : null) || hostname || id;
  return {
    id,
    name: name.slice(0, 100),
    magicDnsName: fqdn && fqdn.includes('.') ? fqdn : null,
    hostname,
    addresses: (d.addresses ?? []).filter((a) => isIP(a) !== 0).slice(0, 8),
    os: printable(d.os, 64),
    online: d.connectedToControl ?? null,
    lastSeen: isoOrNull(d.lastSeen),
    tags: (d.tags ?? []).filter((t) => TAILSCALE_TAG_RE.test(t)).slice(0, 32),
    authorized: d.authorized ?? null,
  };
}

async function readLimited(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) throw new Error('answer too large');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('answer too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

interface CachedToken {
  token: string;
  expiresAt: number;
  scopes: string[] | null;
}

export interface TailscaleClientOptions {
  /** resolved at call time (tests stub it) */
  fetch: () => typeof fetch;
  now?: () => number;
}

export class TailscaleClient {
  readonly #fetch: () => typeof fetch;
  readonly #now: () => number;
  /** OAuth access tokens by cache key (`<orgId>:<credential version>`) */
  readonly #tokens = new Map<string, CachedToken>();

  constructor(opts: TailscaleClientOptions) {
    this.#fetch = opts.fetch;
    this.#now = opts.now ?? Date.now;
  }

  /** drop the cached tokens of an org (after connect / disconnect) */
  forget(orgId: string): void {
    for (const key of this.#tokens.keys()) if (key.startsWith(`${orgId}:`)) this.#tokens.delete(key);
  }

  async #call(what: string, path: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<unknown> {
    let res: Response;
    try {
      res = await this.#fetch()(`${TAILSCALE_API_ORIGIN}${path}`, {
        method: init.method,
        headers: { accept: 'application/json', 'user-agent': 'Hive5', ...init.headers },
        ...(init.body !== undefined ? { body: init.body } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new TailscaleApiError('unavailable', null, what);
    }
    if (!res.ok) {
      // not awaited: a cancel can wait for other readers of the stream
      void res.body?.cancel().catch(() => {});
      const failure: TailscaleFailure = res.status === 401 ? 'auth' : res.status === 403 ? 'forbidden' : res.status === 400 || res.status === 404 || res.status === 422 ? 'rejected' : 'unavailable';
      throw new TailscaleApiError(failure, res.status, what);
    }
    try {
      const text = await readLimited(res);
      return text ? (JSON.parse(text) as unknown) : null;
    } catch {
      throw new TailscaleApiError('unavailable', res.status, what);
    }
  }

  /** OAuth client credentials → access token (cached until shortly before it expires) */
  async #oauthToken(cacheKey: string, cred: Extract<TailscaleCredential, { kind: 'oauth' }>, fresh = false): Promise<CachedToken> {
    const cached = this.#tokens.get(cacheKey);
    if (!fresh && cached && cached.expiresAt > this.#now()) return cached;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret }).toString();
    const raw = await this.#call('token', '/api/v2/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    const parsed = tokenResponseSchema.safeParse(raw);
    if (!parsed.success) throw new TailscaleApiError('unavailable', null, 'token');
    const scopes = parsed.data.scope
      ? parsed.data.scope
          .split(/\s+/)
          .filter((s) => SCOPE_RE.test(s))
          .slice(0, 32)
      : null;
    const lifetimeMs = (parsed.data.expires_in ?? 3600) * 1000;
    const token: CachedToken = { token: parsed.data.access_token, expiresAt: this.#now() + Math.max(0, lifetimeMs - TOKEN_EXPIRY_SKEW_MS), scopes };
    this.#tokens.set(cacheKey, token);
    return token;
  }

  /** an authenticated call; an OAuth token Tailscale no longer accepts is replaced once */
  async #authed(cacheKey: string, cred: TailscaleCredential, what: string, path: string, init: { method: string; body?: unknown }): Promise<unknown> {
    const send = async (bearer: string) =>
      this.#call(what, path, {
        method: init.method,
        headers: { authorization: `Bearer ${bearer}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    if (cred.kind === 'api_key') return send(cred.apiKey);
    const token = await this.#oauthToken(cacheKey, cred);
    try {
      return await send(token.token);
    } catch (err) {
      if (!(err instanceof TailscaleApiError) || err.failure !== 'auth') throw err;
      this.#tokens.delete(cacheKey);
      return send((await this.#oauthToken(cacheKey, cred, true)).token);
    }
  }

  /** Check the credential: OAuth token exchange (scopes) and one device list call. */
  async verify(cacheKey: string, cred: TailscaleCredential, tailnet: string): Promise<{ scopes: string[] | null; devices: TailscaleDevicesResponse }> {
    const scopes = cred.kind === 'oauth' ? (await this.#oauthToken(cacheKey, cred, true)).scopes : null;
    const devices = await this.listDevices(cacheKey, cred, tailnet);
    return { scopes, devices };
  }

  async listDevices(cacheKey: string, cred: TailscaleCredential, tailnet: string): Promise<TailscaleDevicesResponse> {
    const raw = await this.#authed(cacheKey, cred, 'devices', `/api/v2/tailnet/${encodeURIComponent(tailnet)}/devices`, { method: 'GET' });
    const parsed = devicesResponseSchema.safeParse(raw);
    if (!parsed.success) throw new TailscaleApiError('unavailable', null, 'devices');
    const devices: TailscaleDevice[] = [];
    for (const d of parsed.data.devices) {
      const device = toTailscaleDevice(d);
      if (device) devices.push(device);
      if (devices.length > TAILSCALE_DEVICES_MAX) break;
    }
    const truncated = devices.length > TAILSCALE_DEVICES_MAX;
    return { devices: devices.slice(0, TAILSCALE_DEVICES_MAX), truncated };
  }

  /** A one-time (reusable=false), not ephemeral, pre-authorized auth key with `tags`. */
  async createAuthKey(cacheKey: string, cred: TailscaleCredential, tailnet: string, input: { tags: string[]; expirySeconds: number }): Promise<TailscaleAuthKeyCreated> {
    const raw = await this.#authed(cacheKey, cred, 'auth key', `/api/v2/tailnet/${encodeURIComponent(tailnet)}/keys`, {
      method: 'POST',
      body: {
        capabilities: { devices: { create: { reusable: false, ephemeral: false, preauthorized: true, tags: input.tags } } },
        expirySeconds: input.expirySeconds,
        description: 'Hive5 runner',
      },
    });
    const parsed = authKeyResponseSchema.safeParse(raw);
    if (!parsed.success) throw new TailscaleApiError('unavailable', null, 'auth key');
    return {
      id: parsed.data.id,
      key: parsed.data.key,
      tags: [...input.tags],
      expiresAt: isoOrNull(parsed.data.expires) ?? new Date(this.#now() + input.expirySeconds * 1000).toISOString(),
      reusable: false,
      ephemeral: false,
      preauthorized: true,
    };
  }

  /** best effort: delete a key that will not be handed out */
  async deleteAuthKey(cacheKey: string, cred: TailscaleCredential, tailnet: string, keyId: string): Promise<void> {
    await this.#authed(cacheKey, cred, 'delete auth key', `/api/v2/tailnet/${encodeURIComponent(tailnet)}/keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' });
  }
}
