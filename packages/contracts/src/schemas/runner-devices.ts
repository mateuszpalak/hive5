import { z } from 'zod';
import type { Device, DevicesResponse } from '../devices.ts';
import type { DeviceSandboxSettings, DeviceSandboxStatus } from '../device-sandbox.ts';
import type { DeviceHerdrSettings, DeviceIntegrationSettings } from '../local-sessions.ts';
import { conforms, droppable, idSchema, isoDateSchema, unvalidatedObject } from '../wire-schema.ts';

export const deviceSchema = conforms<Device>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    ownerId: idSchema,
    ownerName: z.string().nullable().optional(),
    name: z.string(),
    os: z.string(),
    online: z.boolean(),
    sharedWith: z.array(idSchema),
    createdAt: isoDateSchema,
    lastSeenAt: isoDateSchema.nullable(),
    revokedAt: isoDateSchema.nullable(),
    runnerVersion: z.string().nullable().optional(),
    myDevice: z.boolean().optional(),
    integrations: droppable(unvalidatedObject<DeviceIntegrationSettings>()),
    herdr: droppable(unvalidatedObject<DeviceHerdrSettings>()),
    sandbox: droppable(unvalidatedObject<DeviceSandboxSettings>()),
    sandboxStatus: droppable(unvalidatedObject<DeviceSandboxStatus>().nullable()),
    providerLogin: z.boolean().nullable().optional(),
  }),
);

export const devicesResponseSchema = conforms<DevicesResponse>()(z.looseObject({ devices: z.array(deviceSchema) }));
