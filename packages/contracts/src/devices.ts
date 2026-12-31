import { z } from 'zod';
import type { DeviceUpdate } from './device-update.ts';
import type { Id, IsoDate } from './primitives.ts';
import { type DeviceSandboxStatus, type DeviceSandboxSettings, deviceSandboxSettingsSchema } from './device-sandbox.ts';
import { type DeviceHerdrSettings, deviceHerdrSettingsSchema, type DeviceIntegrationSettings, deviceIntegrationSettingsSchema } from './local-sessions.ts';

export interface Device {
  id: Id;
  orgId: Id;
  ownerId: Id;
  ownerName?: string | null;
  name: string;
  os: string;
  online: boolean;
  sharedWith: Id[];
  createdAt: IsoDate;
  lastSeenAt: IsoDate | null;
  revokedAt: IsoDate | null;
  runnerVersion?: string | null;
  myDevice?: boolean;
  integrations?: DeviceIntegrationSettings;
  herdr?: DeviceHerdrSettings;
  sandbox?: DeviceSandboxSettings;
  sandboxStatus?: DeviceSandboxStatus | null;
  providerLogin?: boolean | null;
  maxConcurrentRuns?: number | null;
  maxRunsSettable?: boolean | null;
  update?: DeviceUpdate;
}

export const registerDeviceBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name').max(80),
  os: z.string().trim().max(40).default(''),
});

export const shareDeviceBodySchema = z.object({ userId: z.string().uuid() });

export interface PreferredDeviceResponse {
  deviceId: Id | null;
}
export const preferredDeviceBodySchema = z.object({ deviceId: z.string().uuid().nullable() });

export const updateDeviceBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  myDevice: z.boolean().optional(),
  integrations: deviceIntegrationSettingsSchema.optional(),
  herdr: deviceHerdrSettingsSchema.optional(),
  sandbox: deviceSandboxSettingsSchema.optional(),
  automaticUpdates: z.boolean().optional(),
});

export const DEVICE_MAX_RUNS = { min: 1, max: 64 } as const;
export const setDeviceMaxRunsBodySchema = z.object({ maxConcurrentRuns: z.number().int().min(DEVICE_MAX_RUNS.min).max(DEVICE_MAX_RUNS.max) });

export interface RegisterDeviceResponse {
  device: Device;
  token: string;
}

export interface DevicesResponse {
  devices: Device[];
}

export const DEVICE_TOKEN_PREFIX = 'hive_dev_';
