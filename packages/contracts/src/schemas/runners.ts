import { z } from 'zod';
import type { Device, DevicesResponse, PreferredDeviceResponse, RegisterDeviceResponse } from '../devices.ts';
import type { DeviceProviderLoginStartResponse } from '../device-provider-login.ts';
import { DEVICE_PROVIDER_LOGIN_PROVIDERS } from '../device-provider-login.ts';
import { LOCAL_LIVE_MODES, deviceWorkspaceSettingsSchema, localSessionSchema, type LocalLiveAttachResponse, type LocalSessionsResponse } from '../local-sessions.ts';
import type { HostRunnerInfo, PairingPollResponse, PairingStartResponse } from '../runner-pairing.ts';
import type { Id, IsoDate } from '../primitives.ts';
import { conforms, droppable, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

const nullableDate = isoDateSchema.nullable();
const workspaceSettings = droppable(deviceWorkspaceSettingsSchema);

export const deviceSchema = conforms<Device>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    ownerId: idSchema,
    ownerName: z.string().nullable().optional(),
    name: z.string(),
    os: z.string(),
    online: z.boolean(),
    sharedWith: z.array(idSchema).default([]),
    createdAt: isoDateSchema,
    lastSeenAt: nullableDate,
    revokedAt: nullableDate,
    runnerVersion: z.string().nullable().optional(),
    myDevice: z.boolean().optional(),
    integrations: droppable(z.looseObject({ herdr: workspaceSettings, orca: workspaceSettings, rex: workspaceSettings })),
    herdr: workspaceSettings,
    sandbox: droppable(
      z.looseObject({
        enabled: z.boolean(),
        paths: z.array(z.looseObject({ path: z.string(), access: tolerantEnum(['read', 'write'], 'read') })),
      }),
    ),
    sandboxStatus: droppable(z.looseObject({ kind: tolerantEnum(['bwrap', 'seatbelt', 'none'], 'none'), reason: z.string().nullable().default(null) }).nullable()),
    providerLogin: z.boolean().nullable().optional(),
  }),
);

export const devicesResponseSchema = conforms<DevicesResponse>()(z.looseObject({ devices: z.array(deviceSchema) }));
export const deviceResponseSchema = conforms<{ device: Device }>()(z.looseObject({ device: deviceSchema }));
export const registerDeviceResponseSchema = conforms<RegisterDeviceResponse>()(z.looseObject({ device: deviceSchema, token: z.string() }));
export const preferredDeviceResponseSchema = conforms<PreferredDeviceResponse>()(z.looseObject({ deviceId: idSchema.nullable() }));

export const okResponseSchema = conforms<{ ok: true }>()(z.looseObject({ ok: z.literal(true) }));

export const pairingStartResponseSchema = conforms<PairingStartResponse>()(
  z.looseObject({
    pairingId: idSchema,
    userCode: z.string(),
    verificationUrl: z.string(),
    pollToken: z.string(),
    intervalSeconds: z.number(),
    expiresAt: isoDateSchema,
  }),
);

export const pairingPollResponseSchema = conforms<PairingPollResponse>()(
  z.discriminatedUnion('status', [
    z.looseObject({ status: z.literal('pending'), expiresAt: isoDateSchema }),
    z.looseObject({ status: z.literal('approved'), device: deviceSchema, token: z.string() }),
    z.looseObject({ status: z.literal('denied') }),
    z.looseObject({ status: z.literal('expired') }),
  ]),
);

export const PAIRING_STATUSES = ['pending', 'approved', 'denied', 'expired', 'delivered'] as const;

export interface PairingInfo {
  id: Id;
  userCode: string;
  name: string;
  os: string;
  runnerVersion: string | null;
  status: (typeof PAIRING_STATUSES)[number];
  expiresAt: IsoDate;
  createdAt?: IsoDate;
  requesterIp?: string | null;
  requesterAgent?: string | null;
  deviceId: Id | null;
}

export const pairingInfoResponseSchema = conforms<{ pairing: PairingInfo }>()(
  z.looseObject({
    pairing: z.looseObject({
      id: idSchema,
      userCode: z.string(),
      name: z.string(),
      os: z.string(),
      runnerVersion: z.string().nullable(),
      status: tolerantEnum(PAIRING_STATUSES, 'expired'),
      expiresAt: isoDateSchema,
      createdAt: isoDateSchema.optional(),
      requesterIp: z.string().nullable().optional(),
      requesterAgent: z.string().nullable().optional(),
      deviceId: idSchema.nullable(),
    }),
  }),
);

export const hostRunnerInfoSchema = conforms<HostRunnerInfo>()(
  z.looseObject({
    state: tolerantEnum(['none', 'unclaimed', 'connecting', 'claimed', 'removed'], 'none'),
    online: z.boolean(),
    name: z.string().nullable(),
    os: z.string().nullable(),
    runnerVersion: z.string().nullable(),
    lastSeenAt: nullableDate,
    canClaim: z.boolean(),
    claimedBy: idSchema.nullable(),
    claimedAt: nullableDate,
    deviceId: idSchema.nullable(),
  }),
);

export const localSessionsResponseSchema = conforms<LocalSessionsResponse>()(
  z.looseObject({
    devices: z.array(
      z.looseObject({
        source: tolerantEnum(['herdr', 'orca', 'rex'], 'herdr').optional(),
        deviceId: idSchema,
        deviceName: z.string(),
        online: z.boolean(),
        available: z.boolean(),
        error: z.string().nullable(),
        sessions: z.array(localSessionSchema),
        updatedAt: nullableDate,
        live: z.boolean().optional(),
        version: z.string().nullable().optional(),
        outdated: z.boolean().optional(),
      }),
    ),
  }),
);

export const localLiveAttachResponseSchema = conforms<LocalLiveAttachResponse>()(
  z.looseObject({
    attachId: z.string(),
    mode: tolerantEnum(LOCAL_LIVE_MODES, 'observe'),
    flavor: tolerantEnum(['core', 'legacy'], 'legacy'),
    cols: z.number().nullable(),
    rows: z.number().nullable(),
    resizable: z.boolean(),
  }),
);

export const deviceProviderLoginStartResponseSchema = conforms<DeviceProviderLoginStartResponse>()(
  z.looseObject({
    loginId: z.string(),
    provider: tolerantEnum(DEVICE_PROVIDER_LOGIN_PROVIDERS, DEVICE_PROVIDER_LOGIN_PROVIDERS[0]),
    url: z.string(),
    expiresAt: isoDateSchema,
  }),
);

export const deviceProviderLoginCancelResponseSchema = conforms<{ cancelled: boolean }>()(z.looseObject({ cancelled: z.boolean() }));
