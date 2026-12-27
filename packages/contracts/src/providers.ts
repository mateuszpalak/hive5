import type { Id, IsoDate } from './primitives.ts';

export const DEFAULT_PROVIDER = 'claude';

const PROVIDER_LABELS: ReadonlyMap<string, string> = new Map([
  ['claude', 'Claude'],
  ['codex', 'Codex'],
]);

export function providerLabel(provider: string | null | undefined): string {
  const id = provider || DEFAULT_PROVIDER;
  return PROVIDER_LABELS.get(id) ?? id;
}

export interface ProviderAccountStatus {
  provider: string;
  connected: boolean;
  account?: { email?: string; plan?: string; organization?: string };
  pendingLogin?: boolean;
  error?: string;
  checkedAt: IsoDate;
  source?: 'server' | 'devices';
  devices?: ProviderDeviceLogin[];
  serverLogin?: ProviderServerLogin;
}

export interface ProviderDeviceLogin {
  deviceId: Id;
  name: string;
  online: boolean;
  loggedIn: boolean | null;
  account?: { email?: string; plan?: string };
  error?: string;
  checkedAt: IsoDate | null;
}

export interface ProviderServerLogin {
  stored: boolean;
  allowed: boolean;
}

export interface ProviderLimitWindow {
  id: string;
  label: string;
  usedPercent: number | null;
  resetsAt: IsoDate | null;
  fetchedAt?: IsoDate;
}

export interface ProviderLimits {
  provider: string;
  windows: ProviderLimitWindow[];
  fetchedAt: IsoDate;
  stale: boolean;
  origin?: ProviderLimitsOrigin;
}

export type ProviderLimitsOrigin = { kind: 'device'; deviceId: Id; deviceName: string } | { kind: 'server' };

export interface ProviderLoginStart {
  loginId: string;
  url: string;
  instructions?: string;
  expiresAt: IsoDate;
  mode?: 'paste_code' | 'device_code';
  userCode?: string;
}
