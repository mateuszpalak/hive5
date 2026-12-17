import type { Id, IsoDate } from './primitives.ts';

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
