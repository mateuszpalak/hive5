import { z } from 'zod';
import type { IsoDate } from './primitives.ts';

export const deviceProviderReportSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  loggedIn: z.boolean().nullable(),
  email: z.string().max(320).optional(),
  plan: z.string().max(80).optional(),
  error: z.string().max(500).optional(),
});
export type DeviceProviderReport = z.infer<typeof deviceProviderReportSchema>;

export const DEVICE_PROVIDER_LOGIN_PROVIDERS = ['claude'] as const;
export type DeviceProviderLoginProvider = (typeof DEVICE_PROVIDER_LOGIN_PROVIDERS)[number];

export const DEVICE_PROVIDER_LOGIN_LIMITS = {
  ttlMs: 10 * 60_000,
  urlTimeoutMs: 30_000,
  confirmTimeoutMs: 90_000,
  codeChars: 2048,
} as const;

export const DEVICE_PROVIDER_LOGIN_ERROR_CODES = [
  'invalid',
  'unsupported',
  'unavailable',
  'no_link',
  'not_waiting',
  'expired',
  'refused',
  'cancelled',
  'failed',
  'offline',
  'outdated',
  'timeout',
] as const;
export type DeviceProviderLoginErrorCode = (typeof DEVICE_PROVIDER_LOGIN_ERROR_CODES)[number];

export const DEVICE_PROVIDER_LOGIN_HOSTS: Record<DeviceProviderLoginProvider, readonly string[]> = {
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
};

export function isDeviceProviderLoginUrl(provider: DeviceProviderLoginProvider, raw: string): boolean {
  if (raw.length > 4000) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return DEVICE_PROVIDER_LOGIN_HOSTS[provider].some((d) => host === d || host.endsWith(`.${d}`));
}

export function normalizeDeviceLoginCode(input: string): string | null {
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (code) value = state ? `${code}#${state}` : code;
    } catch {}
  }
  value = value.replace(/\s+/g, '');
  if (!value || [...value].length > DEVICE_PROVIDER_LOGIN_LIMITS.codeChars) return null;
  for (const ch of value) {
    const c = ch.charCodeAt(0);
    if (c < 0x20 || c === 0x7f) return null;
  }
  return value;
}

export const deviceProviderLoginStartBodySchema = z.object({ provider: z.enum(DEVICE_PROVIDER_LOGIN_PROVIDERS).default('claude') });
export const deviceProviderLoginCompleteBodySchema = z.object({ code: z.string().min(1).max(4000) });

export interface DeviceProviderLoginStartResponse {
  loginId: string;
  provider: DeviceProviderLoginProvider;
  url: string;
  expiresAt: IsoDate;
}

export interface DeviceProviderLoginCompleteResponse {
  ok: true;
}
