import { z } from 'zod';
import type { Automation, AutomationRun } from '../automations.ts';
import type { Id, IsoDate, JsonObject } from '../primitives.ts';
import type { RunProvenance } from '../runs.ts';
import type { ProjectReposResponse } from '../api.ts';
import { PROJECT_REPO_ROLES, PROJECT_REPO_SOURCE_KINDS } from '../projects.ts';
import { runnerHoldSchema } from '../run-where.ts';
import { conforms, droppable, idSchema, isoDateSchema, knownKindArray, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export type AutomationSchedulePreset = { type: 'daily'; time: string } | { type: 'weekdays'; time: string } | { type: 'interval'; minutes: number } | { type: 'cron' };

export type AutomationCatchUpPolicy = 'skip' | 'once' | 'all';

export type AutomationTriggerDef =
  | { kind: 'schedule'; cron: string; timezone?: string; preset?: AutomationSchedulePreset; catchUp?: AutomationCatchUpPolicy }
  | { kind: 'webhook'; source: string; event: string; filter?: JsonObject }
  | { kind: 'event'; event: string; filter?: JsonObject }
  | { kind: 'poll'; source: string; event: string; intervalSeconds: number; params?: JsonObject; dedupeKey?: string; filter?: JsonObject };

export type AutomationActionDef =
  | { id?: string; kind: 'run_agent'; agentId: Id; agentSlug?: string; instruction: string; postToChannelId?: string; wait?: boolean; noChangesMarker?: string; runner?: string }
  | { id?: string; kind: 'run_workflow'; workflowId: Id; workflowSlug?: string; context?: JsonObject; taskId?: string }
  | {
      id?: string;
      kind: 'create_task';
      projectId: string;
      title: string;
      description?: string;
      priority?: 'none' | 'low' | 'medium' | 'high' | 'urgent';
      labels?: string[];
      startWorkflowId?: Id;
      assignee?: { kind: 'user' | 'agent'; slugOrId: string };
      dedupeKey?: string;
    }
  | { id?: string; kind: 'post_message'; channelId: string; body: string };

export interface AutomationDef extends Omit<Automation, 'trigger' | 'actions'> {
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  dedupeKey: string;
  createdBy: Id | null;
  catalogSlug: string | null;
  configMissing?: string[];
  lastStatus: AutomationRun['status'] | null;
  nextRunAt?: IsoDate | null;
}

export interface AutomationRunStep {
  index: number;
  kind: AutomationActionDef['kind'];
  status: 'succeeded' | 'failed' | 'no_changes' | 'skipped';
  output: JsonObject | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate;
}

export interface AutomationRunRecord extends AutomationRun {
  orgId: Id;
  triggerKind: 'schedule' | 'webhook' | 'event' | 'manual' | 'poll';
  triggerEvent: string | null;
  dedupeKey: string | null;
  steps: AutomationRunStep[];
  repeatCount: number;
  lastRepeatAt: IsoDate | null;
}

export interface AutomationEventOption {
  event: string;
  label: string;
  description?: string;
  variables: string[];
}

export interface AutomationOptions {
  agents: { id: Id; name: string; slug: string; avatar: string | null; role: string }[] | null;
  workflows: { id: Id; name: string; slug: string | null; projectId: Id | null }[] | null;
  channels: { id: Id; name: string }[] | null;
  members: { id: Id; name: string; email: string; avatarUrl: string | null; role: string }[];
  apps: { slug: string; name: string; icon: string | null; events: AutomationEventOption[] }[];
  events: AutomationEventOption[];
  variables: string[];
}

export interface AutomationIntegrationField {
  key: string;
  label: string;
  type: 'string' | 'secret' | 'number' | 'boolean' | 'select' | 'url' | (string & {});
  required: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
}

export type AutomationDeliveryMode = 'webhook' | 'polling' | 'webhook+polling' | 'none';

export interface AutomationPollerStatus {
  id: string;
  description: string;
  events: string[];
  enabled: boolean;
  intervalSeconds: number;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  lastError: string | null;
  failures: number;
  lastEventCount: number;
  lastEventAt: IsoDate | null;
}

export interface AutomationIntegrationDelivery {
  mode: AutomationDeliveryMode;
  webhook: { configured: boolean; lastAt: IsoDate | null; lastEvent: string | null; count: number };
  polling: { supported: boolean; enabled: boolean; intervalSeconds: number; defaultIntervalSeconds: number; pollers: AutomationPollerStatus[] };
}

export interface AutomationIntegrationSummary {
  slug: string;
  name: string;
  description: string;
  version: string | null;
  icon: string | null;
  available: boolean;
  configured: boolean;
  enabled: boolean;
  settings: JsonObject;
  secrets: Record<string, boolean>;
  fields: AutomationIntegrationField[];
  webhookUrl: string;
  webhookEvents: string[];
  tools: string[];
  actions: string[];
  updatedAt: IsoDate | null;
  delivery?: AutomationIntegrationDelivery;
}

export interface AutomationPollView {
  id: Id;
  scope: 'integration' | 'automation';
  source: string;
  poller: string;
  enabled: boolean;
  intervalSeconds: number;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  cursor: string | null;
  lastError: string | null;
  failures: number;
  lastEventCount: number;
  lastEventAt: IsoDate | null;
}

export interface AutomationSchedulePreview {
  cron: string;
  nextRuns: string[];
  error: string | null;
}

export interface AutomationPollOutcome {
  ok: boolean;
  fired: number;
  skipped: number;
  error: string | null;
}

const text = z.string();
const nullableText = z.string().nullable();
const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const strings = z.array(z.string());
const count = z.number().int().nonnegative();
const jsonObject = unvalidatedObject<JsonObject>();

const ACTION_KINDS = ['run_agent', 'run_workflow', 'create_task', 'post_message'] as const;
const RUN_STATUSES = ['running', 'succeeded', 'failed', 'no_changes', 'waiting', 'blocked'] as const;

const triggerSchema = conforms<AutomationTriggerDef>()(
  z.discriminatedUnion('kind', [
    z.looseObject({
      kind: z.literal('schedule'),
      cron: text,
      timezone: text.optional(),
      preset: unvalidatedObject<AutomationSchedulePreset>().optional(),
      catchUp: tolerantEnum(['skip', 'once', 'all'], 'skip').optional(),
    }),
    z.looseObject({ kind: z.literal('webhook'), source: text, event: text, filter: jsonObject.optional() }),
    z.looseObject({ kind: z.literal('event'), event: text, filter: jsonObject.optional() }),
    z.looseObject({ kind: z.literal('poll'), source: text, event: text, intervalSeconds: z.number(), params: jsonObject.optional(), dedupeKey: text.optional(), filter: jsonObject.optional() }),
  ]),
);

const actionId = { id: text.optional() };

const actionSchema = conforms<AutomationActionDef>()(
  z.discriminatedUnion('kind', [
    z.looseObject({
      ...actionId,
      kind: z.literal('run_agent'),
      agentId: idSchema,
      agentSlug: text.optional(),
      instruction: text,
      postToChannelId: text.optional(),
      wait: z.boolean().optional(),
      noChangesMarker: text.optional(),
      runner: text.optional(),
    }),
    z.looseObject({ ...actionId, kind: z.literal('run_workflow'), workflowId: idSchema, workflowSlug: text.optional(), context: jsonObject.optional(), taskId: text.optional() }),
    z.looseObject({
      ...actionId,
      kind: z.literal('create_task'),
      projectId: text,
      title: text,
      description: text.optional(),
      priority: tolerantEnum(['none', 'low', 'medium', 'high', 'urgent'], 'none').optional(),
      labels: strings.optional(),
      startWorkflowId: idSchema.optional(),
      assignee: z.looseObject({ kind: tolerantEnum(['user', 'agent'], 'user'), slugOrId: text }).optional(),
      dedupeKey: text.optional(),
    }),
    z.looseObject({ ...actionId, kind: z.literal('post_message'), channelId: text, body: text }),
  ]),
);

export const automationDefSchema = conforms<AutomationDef>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    projectId: nullableId,
    name: text,
    description: text,
    enabled: z.boolean(),
    trigger: triggerSchema,
    actions: knownKindArray(actionSchema, 'kind', ACTION_KINDS),
    ownerId: idSchema,
    runWhere: nullableText.optional(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    lastRunAt: nullableDate,
    dedupeKey: text,
    createdBy: nullableId,
    catalogSlug: nullableText,
    configMissing: strings.optional(),
    lastStatus: tolerantEnum(RUN_STATUSES, null).nullable(),
    nextRunAt: nullableDate.optional(),
  }),
);

export const automationsResponseSchema = conforms<{ automations: AutomationDef[] }>()(z.looseObject({ automations: z.array(automationDefSchema) }));

export const automationResponseSchema = conforms<{ automation: AutomationDef }>()(z.looseObject({ automation: automationDefSchema }));

const pollViewSchema = conforms<AutomationPollView>()(
  z.looseObject({
    id: idSchema,
    scope: tolerantEnum(['integration', 'automation'], 'automation'),
    source: text,
    poller: text,
    enabled: z.boolean(),
    intervalSeconds: z.number(),
    lastPolledAt: nullableDate,
    nextPollAt: nullableDate,
    cursor: nullableText,
    lastError: nullableText,
    failures: count,
    lastEventCount: count,
    lastEventAt: nullableDate,
  }),
);

export const automationDetailResponseSchema = conforms<{ automation: AutomationDef; poll: AutomationPollView | null }>()(
  z.looseObject({ automation: automationDefSchema, poll: pollViewSchema.nullable() }),
);

const runStepSchema = conforms<AutomationRunStep>()(
  z.looseObject({
    index: z.number().int(),
    kind: tolerantEnum(ACTION_KINDS, 'run_agent'),
    status: tolerantEnum(['succeeded', 'failed', 'no_changes', 'skipped'], 'failed'),
    output: jsonObject.nullable(),
    error: nullableText,
    startedAt: isoDateSchema,
    finishedAt: isoDateSchema,
  }),
);

const runRecordSchema = conforms<AutomationRunRecord>()(
  z.looseObject({
    id: idSchema,
    automationId: idSchema,
    status: tolerantEnum(RUN_STATUSES, 'failed'),
    runnerHold: droppable(runnerHoldSchema.nullable()),
    triggerPayload: jsonObject,
    idempotencyKey: nullableText.optional(),
    output: jsonObject.nullable(),
    error: nullableText,
    startedAt: isoDateSchema,
    finishedAt: nullableDate,
    provenance: droppable(unvalidatedObject<RunProvenance>().nullable()),
    orgId: idSchema,
    triggerKind: tolerantEnum(['schedule', 'webhook', 'event', 'manual', 'poll'], 'manual'),
    triggerEvent: nullableText,
    dedupeKey: nullableText,
    steps: z.array(runStepSchema),
    repeatCount: count,
    lastRepeatAt: nullableDate,
  }),
);

export const automationRunsResponseSchema = conforms<{ runs: AutomationRunRecord[] }>()(z.looseObject({ runs: z.array(runRecordSchema) }));

const eventOptionSchema = conforms<AutomationEventOption>()(z.looseObject({ event: text, label: text, description: text.optional(), variables: strings }));

export const automationOptionsSchema = conforms<AutomationOptions>()(
  z.looseObject({
    agents: z.array(z.looseObject({ id: idSchema, name: text, slug: text, avatar: nullableText, role: text })).nullable(),
    workflows: z.array(z.looseObject({ id: idSchema, name: text, slug: nullableText, projectId: nullableId })).nullable(),
    channels: z.array(z.looseObject({ id: idSchema, name: text })).nullable(),
    members: z.array(z.looseObject({ id: idSchema, name: text, email: text, avatarUrl: nullableText, role: text })),
    apps: z.array(z.looseObject({ slug: text, name: text, icon: nullableText, events: z.array(eventOptionSchema) })),
    events: z.array(eventOptionSchema),
    variables: strings,
  }),
);

export const automationSchedulePreviewSchema = conforms<AutomationSchedulePreview>()(z.looseObject({ cron: text, nextRuns: strings, error: nullableText }));

export const automationRunStartedSchema = conforms<{ runId: Id }>()(z.looseObject({ runId: idSchema }));

const pollOutcomeShape = { ok: z.boolean(), fired: count, skipped: count, error: nullableText };

export const automationPollOutcomeSchema = conforms<AutomationPollOutcome>()(z.looseObject(pollOutcomeShape));

const integrationFieldSchema = conforms<AutomationIntegrationField>()(
  z.looseObject({
    key: text,
    label: text,
    type: text,
    required: z.boolean(),
    help: text.optional(),
    placeholder: text.optional(),
    options: z.array(z.looseObject({ value: text, label: text })).optional(),
  }),
);

const pollerStatusSchema = conforms<AutomationPollerStatus>()(
  z.looseObject({
    id: text,
    description: text,
    events: strings,
    enabled: z.boolean(),
    intervalSeconds: z.number(),
    lastPolledAt: nullableDate,
    nextPollAt: nullableDate,
    lastError: nullableText,
    failures: count,
    lastEventCount: count,
    lastEventAt: nullableDate,
  }),
);

const deliverySchema = conforms<AutomationIntegrationDelivery>()(
  z.looseObject({
    mode: tolerantEnum(['webhook', 'polling', 'webhook+polling', 'none'], 'none'),
    webhook: z.looseObject({ configured: z.boolean(), lastAt: nullableDate, lastEvent: nullableText, count }),
    polling: z.looseObject({ supported: z.boolean(), enabled: z.boolean(), intervalSeconds: z.number(), defaultIntervalSeconds: z.number(), pollers: z.array(pollerStatusSchema) }),
  }),
);

const integrationSummarySchema = conforms<AutomationIntegrationSummary>()(
  z.looseObject({
    slug: text,
    name: text,
    description: text,
    version: nullableText,
    icon: nullableText,
    available: z.boolean(),
    configured: z.boolean(),
    enabled: z.boolean(),
    settings: jsonObject,
    secrets: z.record(z.string(), z.boolean()),
    fields: z.array(integrationFieldSchema),
    webhookUrl: text,
    webhookEvents: strings,
    tools: strings,
    actions: strings,
    updatedAt: nullableDate,
    delivery: droppable(deliverySchema),
  }),
);

export const automationIntegrationsResponseSchema = conforms<{ integrations: AutomationIntegrationSummary[] }>()(z.looseObject({ integrations: z.array(integrationSummarySchema) }));

export const automationIntegrationResponseSchema = conforms<{ integration: AutomationIntegrationSummary }>()(z.looseObject({ integration: integrationSummarySchema }));

export const automationIntegrationTestSchema = conforms<{ ok: boolean; message: string }>()(z.looseObject({ ok: z.boolean(), message: text }));

export const automationIntegrationPollSchema = conforms<{ results: AutomationPollOutcome[]; integration: AutomationIntegrationSummary }>()(
  z.looseObject({ results: z.array(z.looseObject(pollOutcomeShape)), integration: integrationSummarySchema }),
);

export const automationReposResponseSchema = conforms<ProjectReposResponse>()(
  z.looseObject({
    repos: z.array(
      z.looseObject({
        id: idSchema,
        orgId: idSchema,
        projectId: idSchema,
        slug: text,
        name: text,
        role: tolerantEnum(PROJECT_REPO_ROLES, 'other'),
        description: text.default(''),
        sourceKind: tolerantEnum(PROJECT_REPO_SOURCE_KINDS, 'path'),
        source: text,
        githubRepo: nullableText,
        defaultBranch: nullableText,
        sentryProject: nullableText.optional(),
        primary: z.boolean(),
        position: z.number(),
        createdAt: isoDateSchema,
        updatedAt: isoDateSchema,
      }),
    ),
  }),
);
