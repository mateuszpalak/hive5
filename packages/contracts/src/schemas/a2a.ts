import { z } from 'zod';
import { A2A_TASK_STATES, type A2AAgentCardSummary, type A2AToken, type AdvertisedSkill, type ExposedAgentView, type RemoteAgent, type RemoteAgentAuth, type RemoteAgentTask } from '../a2a.ts';
import type { JsonObject } from '../primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const nullableDate = isoDateSchema.nullable();
const strings = z.array(z.string()).catch([]);

const skillSchema = conforms<AdvertisedSkill>()(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    description: z.string().default(''),
    tags: strings.default([]),
    examples: z.array(z.string()).optional(),
  }),
);

const cardSummarySchema = conforms<A2AAgentCardSummary>()(
  z.looseObject({
    name: z.string(),
    description: z.string().default(''),
    version: z.string().default(''),
    url: z.string(),
    protocolVersion: z.string().nullable().default(null),
    provider: z.looseObject({ organization: z.string(), url: z.string().optional() }).nullable().catch(null),
    capabilities: z.looseObject({ streaming: z.boolean().catch(false), pushNotifications: z.boolean().catch(false) }).catch({ streaming: false, pushNotifications: false }),
    defaultInputModes: strings,
    defaultOutputModes: strings,
    skills: z.array(skillSchema).catch([]),
    iconUrl: z.string().nullable().optional(),
  }),
);

const remoteAuthSchema = conforms<RemoteAgentAuth>()(
  z
    .discriminatedUnion('kind', [
      z.looseObject({ kind: z.literal('none') }),
      z.looseObject({ kind: z.literal('bearer'), configured: z.boolean() }),
      z.looseObject({ kind: z.literal('api_key'), headerName: z.string(), configured: z.boolean() }),
    ])
    .catch({ kind: 'none' }),
);

const remoteAgentSchema = conforms<RemoteAgent>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    slug: z.string(),
    name: z.string(),
    cardUrl: z.string(),
    card: cardSummarySchema.nullable().catch(null),
    auth: remoteAuthSchema,
    enabled: z.boolean(),
    status: tolerantEnum(['ok', 'unreachable', 'auth_failed', 'invalid_card'], 'invalid_card'),
    statusMessage: z.string().nullable(),
    createdBy: idSchema,
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    lastCheckedAt: nullableDate,
  }),
);

const remoteTaskSchema = conforms<RemoteAgentTask>()(
  z.looseObject({
    id: idSchema,
    remoteAgentId: idSchema,
    orgId: idSchema,
    actingUserId: idSchema,
    taskId: z.string().nullable(),
    contextId: z.string().nullable(),
    state: tolerantEnum(A2A_TASK_STATES, 'unknown'),
    input: z.string(),
    output: z.string().nullable(),
    artifacts: z.array(z.looseObject({ name: z.string(), mimeType: z.string(), text: z.string().optional(), url: z.string().optional() })).catch([]),
    error: z.string().nullable(),
    context: unvalidatedObject<JsonObject>().catch({}),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  }),
);

const exposedAgentSchema = conforms<ExposedAgentView>()(
  z.looseObject({
    agentId: idSchema,
    slug: z.string(),
    name: z.string(),
    avatar: z.string().nullable(),
    role: z.string(),
    published: z.boolean(),
    cardPublic: z.boolean(),
    customSkills: z.array(skillSchema).nullable(),
    skills: z.array(skillSchema),
    cardUrl: z.string(),
    endpointUrl: z.string(),
    updatedAt: nullableDate,
  }),
);

const a2aTokenSchema = conforms<A2AToken>()(
  z.looseObject({
    id: idSchema,
    agentId: idSchema,
    userId: idSchema,
    userName: z.string(),
    name: z.string(),
    createdAt: isoDateSchema,
    lastUsedAt: nullableDate,
    expiresAt: isoDateSchema,
  }),
);

export const a2aTokensResponseSchema = conforms<{ tokens: A2AToken[] }>()(z.looseObject({ tokens: z.array(a2aTokenSchema) }));
export const a2aTokenCreatedSchema = conforms<{ token: string; info: A2AToken }>()(z.looseObject({ token: z.string(), info: a2aTokenSchema }));
export const a2aExposuresResponseSchema = conforms<{ agents: ExposedAgentView[] }>()(z.looseObject({ agents: z.array(exposedAgentSchema) }));
export const a2aExposureResponseSchema = conforms<{ agent: ExposedAgentView }>()(z.looseObject({ agent: exposedAgentSchema }));
export const a2aCardPreviewResponseSchema = conforms<{ card: Record<string, unknown> }>()(z.looseObject({ card: z.record(z.string(), z.unknown()) }));
export const remoteAgentsResponseSchema = conforms<{ remoteAgents: RemoteAgent[] }>()(z.looseObject({ remoteAgents: z.array(remoteAgentSchema) }));
export const remoteAgentResponseSchema = conforms<{ remoteAgent: RemoteAgent }>()(z.looseObject({ remoteAgent: remoteAgentSchema }));
export const remoteAgentTestResponseSchema = conforms<{ remoteAgent: RemoteAgent; task: RemoteAgentTask | null }>()(
  z.looseObject({ remoteAgent: remoteAgentSchema, task: remoteTaskSchema.nullable() }),
);
export const remoteAgentTasksResponseSchema = conforms<{ tasks: RemoteAgentTask[] }>()(z.looseObject({ tasks: z.array(remoteTaskSchema) }));
export const remoteAgentTaskResponseSchema = conforms<{ task: RemoteAgentTask }>()(z.looseObject({ task: remoteTaskSchema }));
