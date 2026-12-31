import { z } from 'zod';
import type { Device, DevicesResponse } from '../devices.ts';
import { DEVICE_UPDATE_STATES } from '../device-update.ts';
import { deviceWorkspaceSettingsSchema } from '../local-sessions.ts';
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
    maxConcurrentRuns: z.number().int().positive().nullable().optional(),
    maxRunsSettable: z.boolean().nullable().optional(),
    update: droppable(
      z.looseObject({
        state: tolerantEnum(DEVICE_UPDATE_STATES, 'idle'),
        release: z.string().nullable().default(null),
        error: z.string().nullable().default(null),
        newVersion: z.string().nullable().default(null),
        supported: z.boolean().nullable().default(null),
        automatic: z.boolean().default(false),
      }),
    ),
  }),
);

export const devicesResponseSchema = conforms<DevicesResponse>()(z.looseObject({ devices: z.array(deviceSchema) }));
