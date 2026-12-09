import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-532 (D51): the org's Tailscale integration, used by Settings → Devices → "Add VPS"
 * (PLQ-507). Opt-in and off by default: an org without a stored connection has no integration.
 * Only org admins (and owners) connect, read and use it. The server talks only to the fixed host
 * `TAILSCALE_API_ORIGIN`, never to a URL a person typed.
 *
 *   GET    /api/runners/tailscale             status (never a secret)
 *   PUT    /api/runners/tailscale             connect or replace the credentials → status
 *   DELETE /api/runners/tailscale             disconnect (the stored secret is deleted)
 *   GET    /api/runners/tailscale/devices     the tailnet's machines (bounded list)
 *   POST   /api/runners/tailscale/auth-keys   a one-time, pre-authorized, short-lived auth key,
 *                                             returned once and never stored
 *
 * Credentials: an OAuth client (preferred; scopes `devices:core:read`, plus `auth_keys` with a tag
 * the client owns for auth keys) or an API key. The secret is sealed (AES-256-GCM) on the server and
 * never returned, logged or put into an error.
 */
export const TAILSCALE_API_ORIGIN = 'https://api.tailscale.com';

/**
 * PLQ-637 (D86): the Marketplace item (`catalog/apps/tailscale`, a built-in app without plugin
 * code) that switches the integration on for an org. Admins only install it; without an enabled
 * installation the routes above refuse (`tailscale_not_installed`), except the status and
 * DELETE. Uninstalling it deletes the stored connection.
 */
export const TAILSCALE_APP_SLUG = 'tailscale';

/** the tailnet of the credential's owner */
export const TAILSCALE_DEFAULT_TAILNET = '-';
/** the tag a runner's auth key gets unless the admin picks others */
export const TAILSCALE_DEFAULT_TAG = 'tag:hive5-runner';

/** `-`, a tailnet name (`example.com`, `user@example.com`, `example-a.ts.net`) or a tailnet ID */
export const TAILSCALE_TAILNET_RE = /^(?:-|[A-Za-z0-9][A-Za-z0-9._@+-]{0,199})$/;
/** Tailscale ACL tags: `tag:` and a name of letters, digits and dashes that starts with a letter */
export const TAILSCALE_TAG_RE = /^tag:[A-Za-z][A-Za-z0-9-]{0,62}$/;
export const TAILSCALE_OAUTH_CLIENT_ID_RE = /^[A-Za-z0-9_-]{4,100}$/;
export const TAILSCALE_OAUTH_CLIENT_SECRET_RE = /^tskey-client-[A-Za-z0-9_-]{8,200}$/;
export const TAILSCALE_API_KEY_RE = /^tskey-api-[A-Za-z0-9_-]{8,200}$/;
/** what `runner.sh --tailscale-auth-key*` accepts (`tskey-auth-…`) */
export const TAILSCALE_AUTH_KEY_RE = /^tskey-auth-[A-Za-z0-9_-]{8,200}$/;

export const TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN = 60;
export const TAILSCALE_AUTH_KEY_TTL_MAX_MIN = 60;
export const TAILSCALE_AUTH_KEY_MAX_TAGS = 8;
/** the device list is cut here (`truncated: true`) */
export const TAILSCALE_DEVICES_MAX = 500;

export const tailscaleTailnetSchema = z.string().trim().regex(TAILSCALE_TAILNET_RE, 'Invalid tailnet name');
export const tailscaleTagSchema = z.string().trim().regex(TAILSCALE_TAG_RE, 'A tag looks like tag:hive5-runner');
export const tailscaleTagsSchema = z
  .array(tailscaleTagSchema)
  .min(1)
  .max(TAILSCALE_AUTH_KEY_MAX_TAGS)
  .refine((tags) => new Set(tags).size === tags.length, 'Duplicate tag');

export type TailscaleAuthKind = 'oauth' | 'api_key';

/**
 * What the stored credential can do. `devices:read`: proven by a device list call when it was
 * connected. `auth_keys`: the admin enabled auth keys and (for an OAuth client whose token names
 * its scopes) the client has the `auth_keys` scope.
 */
export const TAILSCALE_CAPABILITIES = ['devices:read', 'auth_keys'] as const;
export type TailscaleCapability = (typeof TAILSCALE_CAPABILITIES)[number];

/** PUT /api/runners/tailscale */
export const tailscaleConnectBodySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('oauth'),
    clientId: z.string().trim().regex(TAILSCALE_OAUTH_CLIENT_ID_RE, 'Invalid OAuth client ID'),
    clientSecret: z.string().trim().regex(TAILSCALE_OAUTH_CLIENT_SECRET_RE, 'An OAuth client secret starts with tskey-client-'),
    tailnet: tailscaleTailnetSchema.default(TAILSCALE_DEFAULT_TAILNET),
    /** allow one-time auth keys for new runners (needs the `auth_keys` scope) */
    authKeys: z.boolean().default(false),
  }),
  z.strictObject({
    kind: z.literal('api_key'),
    apiKey: z.string().trim().regex(TAILSCALE_API_KEY_RE, 'An API key starts with tskey-api-'),
    tailnet: tailscaleTailnetSchema.default(TAILSCALE_DEFAULT_TAILNET),
    authKeys: z.boolean().default(false),
  }),
]);
export type TailscaleConnectBody = z.input<typeof tailscaleConnectBodySchema>;

/**
 * GET / PUT /api/runners/tailscale. Never carries a secret. `installed`: the org has the
 * Tailscale Marketplace item installed and turned on (PLQ-637); without it nothing is connected.
 */
export type TailscaleStatus =
  | { connected: false; installed: boolean }
  | {
      connected: true;
      installed: true;
      authKind: TailscaleAuthKind;
      tailnet: string;
      /** scopes the OAuth token reported (empty for an API key or when Tailscale did not say) */
      scopes: string[];
      capabilities: TailscaleCapability[];
      /** false after SESSION_SECRET was rotated: the secret cannot be opened, connect again */
      secretReadable: boolean;
      connectedBy: Id | null;
      connectedAt: IsoDate;
      updatedAt: IsoDate;
      verifiedAt: IsoDate | null;
    };

export interface TailscaleDevice {
  /** Tailscale's device id (the API's `nodeId` when present, else `id`) */
  id: string;
  /** machine name in the tailnet (first label of the MagicDNS name) */
  name: string;
  /** MagicDNS name, e.g. `vps-1.example-a.ts.net` (null when Tailscale did not send one) */
  magicDnsName: string | null;
  /** the OS host name the machine reported */
  hostname: string | null;
  /** tailnet addresses (100.x.y.z, fd7a:115c:a1e0::…) */
  addresses: string[];
  os: string | null;
  /** connected to the coordination server now; null when Tailscale did not say */
  online: boolean | null;
  lastSeen: IsoDate | null;
  tags: string[];
  authorized: boolean | null;
}

export interface TailscaleDevicesResponse {
  devices: TailscaleDevice[];
  /** more than TAILSCALE_DEVICES_MAX devices: the rest was left out */
  truncated: boolean;
}

/** POST /api/runners/tailscale/auth-keys */
export const tailscaleAuthKeyBodySchema = z.strictObject({
  tags: tailscaleTagsSchema.default([TAILSCALE_DEFAULT_TAG]),
  expiryMinutes: z.number().int().min(5).max(TAILSCALE_AUTH_KEY_TTL_MAX_MIN).default(TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN),
});
export type TailscaleAuthKeyBody = z.input<typeof tailscaleAuthKeyBodySchema>;

/** an auth key's metadata (no secret) */
export interface TailscaleAuthKeyInfo {
  id: string;
  tags: string[];
  expiresAt: IsoDate;
  /** always false: single use */
  reusable: false;
  /** always false: the machine stays in the tailnet when it goes offline */
  ephemeral: false;
  /** always true: no approval in the Tailscale admin console */
  preauthorized: true;
}

export interface TailscaleAuthKeyCreated extends TailscaleAuthKeyInfo {
  /** `tskey-auth-…`, shown once, never stored by Hive5 */
  key: string;
}
