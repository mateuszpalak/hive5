import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export const TAILSCALE_API_ORIGIN = 'https://api.tailscale.com';

export const TAILSCALE_APP_SLUG = 'tailscale';

export const TAILSCALE_DEFAULT_TAILNET = '-';
export const TAILSCALE_DEFAULT_TAG = 'tag:hive5-runner';

export const TAILSCALE_TAILNET_RE = /^(?:-|[A-Za-z0-9][A-Za-z0-9._@+-]{0,199})$/;
export const TAILSCALE_TAG_RE = /^tag:[A-Za-z][A-Za-z0-9-]{0,62}$/;
export const TAILSCALE_OAUTH_CLIENT_ID_RE = /^[A-Za-z0-9_-]{4,100}$/;
export const TAILSCALE_OAUTH_CLIENT_SECRET_RE = /^tskey-client-[A-Za-z0-9_-]{8,200}$/;
export const TAILSCALE_API_KEY_RE = /^tskey-api-[A-Za-z0-9_-]{8,200}$/;
export const TAILSCALE_AUTH_KEY_RE = /^tskey-auth-[A-Za-z0-9_-]{8,200}$/;

export const TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN = 60;
export const TAILSCALE_AUTH_KEY_TTL_MAX_MIN = 60;
export const TAILSCALE_AUTH_KEY_MAX_TAGS = 8;
export const TAILSCALE_DEVICES_MAX = 500;

export const tailscaleTailnetSchema = z.string().trim().regex(TAILSCALE_TAILNET_RE, 'Invalid tailnet name');
export const tailscaleTagSchema = z.string().trim().regex(TAILSCALE_TAG_RE, 'A tag looks like tag:hive5-runner');
export const tailscaleTagsSchema = z
  .array(tailscaleTagSchema)
  .min(1)
  .max(TAILSCALE_AUTH_KEY_MAX_TAGS)
  .refine((tags) => new Set(tags).size === tags.length, 'Duplicate tag');

export type TailscaleAuthKind = 'oauth' | 'api_key';

export const TAILSCALE_CAPABILITIES = ['devices:read', 'auth_keys'] as const;
export type TailscaleCapability = (typeof TAILSCALE_CAPABILITIES)[number];

export const tailscaleConnectBodySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('oauth'),
    clientId: z.string().trim().regex(TAILSCALE_OAUTH_CLIENT_ID_RE, 'Invalid OAuth client ID'),
    clientSecret: z.string().trim().regex(TAILSCALE_OAUTH_CLIENT_SECRET_RE, 'An OAuth client secret starts with tskey-client-'),
    tailnet: tailscaleTailnetSchema.default(TAILSCALE_DEFAULT_TAILNET),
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

export type TailscaleStatus =
  | { connected: false; installed: boolean }
  | {
      connected: true;
      installed: true;
      authKind: TailscaleAuthKind;
      tailnet: string;
      scopes: string[];
      capabilities: TailscaleCapability[];
      secretReadable: boolean;
      connectedBy: Id | null;
      connectedAt: IsoDate;
      updatedAt: IsoDate;
      verifiedAt: IsoDate | null;
    };

export interface TailscaleDevice {
  id: string;
  name: string;
  magicDnsName: string | null;
  hostname: string | null;
  addresses: string[];
  os: string | null;
  online: boolean | null;
  lastSeen: IsoDate | null;
  tags: string[];
  authorized: boolean | null;
}

export interface TailscaleDevicesResponse {
  devices: TailscaleDevice[];
  truncated: boolean;
}

export const tailscaleAuthKeyBodySchema = z.strictObject({
  tags: tailscaleTagsSchema.default([TAILSCALE_DEFAULT_TAG]),
  expiryMinutes: z.number().int().min(5).max(TAILSCALE_AUTH_KEY_TTL_MAX_MIN).default(TAILSCALE_AUTH_KEY_TTL_DEFAULT_MIN),
});
export type TailscaleAuthKeyBody = z.input<typeof tailscaleAuthKeyBodySchema>;

export interface TailscaleAuthKeyInfo {
  id: string;
  tags: string[];
  expiresAt: IsoDate;
  reusable: false;
  ephemeral: false;
  preauthorized: true;
}

export interface TailscaleAuthKeyCreated extends TailscaleAuthKeyInfo {
  key: string;
}
