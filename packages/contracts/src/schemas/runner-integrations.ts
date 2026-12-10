import { z } from 'zod';
import type { OrcaHandoff, OrcaHandoffOptions, OrcaHandoffsResponse } from '../orca-handoff.ts';
import type { RunnerInstallCommandResponse } from '../runner-install.ts';
import type { RunnerPairingTokenInfo, RunnerPairingTokensResponse } from '../runner-pairing.ts';
import { TAILSCALE_CAPABILITIES, type TailscaleDevicesResponse, type TailscaleStatus } from '../tailscale.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

const nullableDate = isoDateSchema.nullable();

export const tailscaleStatusSchema = conforms<TailscaleStatus>()(
  z.discriminatedUnion('connected', [
    z.looseObject({ connected: z.literal(false), installed: z.boolean() }),
    z.looseObject({
      connected: z.literal(true),
      installed: z.literal(true),
      authKind: tolerantEnum(['oauth', 'api_key'], 'api_key'),
      tailnet: z.string(),
      scopes: z.array(z.string()),
      capabilities: z.array(z.string()).transform((caps) => TAILSCALE_CAPABILITIES.filter((c) => caps.includes(c))),
      secretReadable: z.boolean(),
      connectedBy: idSchema.nullable(),
      connectedAt: isoDateSchema,
      updatedAt: isoDateSchema,
      verifiedAt: nullableDate,
    }),
  ]),
);

export const tailscaleDevicesResponseSchema = conforms<TailscaleDevicesResponse>()(
  z.looseObject({
    devices: z.array(
      z.looseObject({
        id: z.string(),
        name: z.string(),
        magicDnsName: z.string().nullable(),
        hostname: z.string().nullable(),
        addresses: z.array(z.string()),
        os: z.string().nullable(),
        online: z.boolean().nullable(),
        lastSeen: nullableDate,
        tags: z.array(z.string()),
        authorized: z.boolean().nullable(),
      }),
    ),
    truncated: z.boolean(),
  }),
);

const pairingTokenSchema = conforms<RunnerPairingTokenInfo>()(
  z.looseObject({
    id: idSchema,
    scope: z.literal('runner'),
    name: z.string().nullable(),
    useAsMyDevice: z.boolean(),
    createdBy: idSchema,
    createdAt: isoDateSchema,
    expiresAt: isoDateSchema,
    usedAt: nullableDate,
    deviceId: idSchema.nullable(),
    status: tolerantEnum(['active', 'used', 'expired', 'revoked'], 'expired'),
  }),
);

export const runnerPairingTokensResponseSchema = conforms<RunnerPairingTokensResponse>()(z.looseObject({ tokens: z.array(pairingTokenSchema) }));

export const runnerInstallCommandResponseSchema = conforms<RunnerInstallCommandResponse>()(
  z.looseObject({
    command: z.string(),
    args: z.looseObject({ serverUrl: z.string(), pairingToken: z.string(), tailscaleAuthKey: z.string().optional(), name: z.string().optional() }),
    scriptUrl: z.string(),
    pairingToken: pairingTokenSchema,
    tailscaleAuthKey: z
      .looseObject({
        id: z.string(),
        tags: z.array(z.string()),
        expiresAt: isoDateSchema,
        reusable: z.literal(false),
        ephemeral: z.literal(false),
        preauthorized: z.literal(true),
      })
      .nullable(),
  }),
);

const orcaHandoffSchema = conforms<OrcaHandoff>()(
  z.looseObject({
    id: idSchema,
    taskId: idSchema,
    deviceId: idSchema,
    deviceName: z.string().nullable(),
    userId: idSchema,
    agent: z.string(),
    repoName: z.string(),
    worktreeName: z.string().nullable(),
    branch: z.string().nullable(),
    worktreePath: z.string(),
    linearIssue: z.string().nullable(),
    status: tolerantEnum(['open', 'returned', 'dismissed', 'expired'], 'expired'),
    agentState: z.string().nullable(),
    commentId: idSchema.nullable(),
    createdAt: isoDateSchema,
    returnedAt: nullableDate,
  }),
);

export const orcaHandoffResponseSchema = conforms<{ handoff: OrcaHandoff }>()(z.looseObject({ handoff: orcaHandoffSchema }));

export const orcaHandoffsResponseSchema = conforms<OrcaHandoffsResponse>()(
  z.looseObject({
    enabled: z.boolean(),
    handoffs: z.array(orcaHandoffSchema),
    devices: z.array(z.looseObject({ id: idSchema, name: z.string(), online: z.boolean(), supported: z.boolean() })),
    draft: z.looseObject({ name: z.string(), prompt: z.string(), linearIssue: z.string().nullable(), githubRepo: z.string().nullable() }).nullable(),
  }),
);

export const orcaHandoffOptionsResponseSchema = conforms<OrcaHandoffOptions>()(
  z.looseObject({
    repos: z.array(z.looseObject({ id: z.string(), name: z.string(), path: z.string(), remote: z.string().nullable().optional() })),
    agents: z.array(z.looseObject({ id: z.string(), name: z.string(), default: z.boolean().optional() })),
  }),
);
