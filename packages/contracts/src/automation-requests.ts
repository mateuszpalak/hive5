import { z } from 'zod';
import { AUTOMATION_POLL_MAX_INTERVAL_SECONDS, AUTOMATION_POLL_MIN_INTERVAL_SECONDS } from './automations.ts';
import { jsonObjectSchema } from './json.ts';
import { runWhereSchema } from './run-where.ts';
import { isUuid } from './uuid.ts';

const uuid = z.string().uuid();
const idOrTemplate = z
  .string()
  .max(200)
  .refine((v) => v === '' || isUuid(v) || /\{\{.+\}\}/.test(v), 'An identifier or a {{…}} variable is required');
const uniqueIds = (actions: { id?: string | undefined }[], ctx: z.RefinementCtx) => {
  const ids = actions.flatMap((a) => (a.id ? [a.id] : []));
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Duplicate action ids' });
};

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time in the HH:MM format');

export const automationSchedulePresetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('daily'), time }),
  z.object({ type: z.literal('weekdays'), time }),
  z.object({
    type: z.literal('interval'),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60),
  }),
  z.object({ type: z.literal('cron') }),
]);
export type AutomationSchedulePreset = z.infer<typeof automationSchedulePresetSchema>;

export const AUTOMATION_CATCH_UP_POLICIES = ['skip', 'once', 'all'] as const;
export type AutomationCatchUpPolicy = (typeof AUTOMATION_CATCH_UP_POLICIES)[number];

const eventName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9_.*-]+$/i, 'Invalid event name');
const sourceSlug = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9-]+$/);

export const automationScheduleTriggerSchema = z.object({
  kind: z.literal('schedule'),
  cron: z.string().trim().max(120).default(''),
  timezone: z.string().max(64).optional(),
  preset: automationSchedulePresetSchema.optional(),
  catchUp: z.enum(AUTOMATION_CATCH_UP_POLICIES).optional(),
});

export const automationPollTriggerSchema = z.object({
  kind: z.literal('poll'),
  source: sourceSlug,
  event: eventName,
  intervalSeconds: z
    .number()
    .int()
    .min(AUTOMATION_POLL_MIN_INTERVAL_SECONDS, `Polling interval: at least ${AUTOMATION_POLL_MIN_INTERVAL_SECONDS} s`)
    .max(AUTOMATION_POLL_MAX_INTERVAL_SECONDS, 'Polling interval: at most 7 days'),
  params: jsonObjectSchema.optional(),
  dedupeKey: z.string().max(500).optional(),
  filter: jsonObjectSchema.optional(),
});

export const automationWebhookTriggerSchema = z.object({ kind: z.literal('webhook'), source: sourceSlug, event: eventName, filter: jsonObjectSchema.optional() });

export const automationEventTriggerSchema = z.object({ kind: z.literal('event'), event: z.string().trim(), filter: jsonObjectSchema.optional() });

export const automationTriggerSchema = z.discriminatedUnion('kind', [automationScheduleTriggerSchema, automationPollTriggerSchema, automationWebhookTriggerSchema, automationEventTriggerSchema]);
export type AutomationTriggerDef = z.output<typeof automationTriggerSchema>;
export type AutomationScheduleTrigger = z.output<typeof automationScheduleTriggerSchema>;
export type AutomationPollTriggerDef = z.output<typeof automationPollTriggerSchema>;

const text = (max: number) => z.string().max(max);
const actionId = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Action id: letters, digits and _')
  .max(40)
  .optional();

export const automationActionSchema = z
  .discriminatedUnion('kind', [
    z.object({
      id: actionId,
      kind: z.literal('run_agent'),
      agentId: z.union([uuid, z.literal('')]).default(''),
      agentSlug: z.string().max(64).optional(),
      instruction: text(20_000).trim().min(1, 'Give an instruction for the agent'),
      postToChannelId: idOrTemplate.optional(),
      replyToOwnerDm: z.boolean().optional(),
      wait: z.boolean().optional(),
      noChangesMarker: z.string().max(100).optional(),
      runner: z
        .string()
        .trim()
        .regex(/^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/, 'runner: server, my-device or device:<id>')
        .optional(),
    }),
    z.object({
      id: actionId,
      kind: z.literal('run_workflow'),
      workflowId: z.union([uuid, z.literal('')]).default(''),
      workflowSlug: z.string().max(64).optional(),
      context: jsonObjectSchema.optional(),
      taskId: idOrTemplate.optional(),
    }),
    z.object({
      id: actionId,
      kind: z.literal('create_task'),
      projectId: idOrTemplate.default(''),
      title: text(500).trim().min(1, 'Give a task title'),
      description: text(50_000).optional(),
      priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
      labels: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
      startWorkflowId: z.union([uuid, z.literal('')]).optional(),
      assignee: z.object({ kind: z.enum(['user', 'agent']), slugOrId: z.string().max(200) }).optional(),
      dedupeKey: z.string().max(500).optional(),
    }),
    z.object({
      id: actionId,
      kind: z.literal('post_message'),
      channelId: idOrTemplate.refine((v) => v !== '', 'Choose a channel'),
      body: text(20_000).trim().min(1, 'Give the message content'),
    }),
  ])
  .superRefine((a, ctx) => {
    if (a.kind === 'run_agent' && !a.agentId && !a.agentSlug) ctx.addIssue({ code: 'custom', path: ['agentId'], message: 'Choose an agent' });
    if (a.kind === 'run_workflow' && !a.workflowId && !a.workflowSlug) ctx.addIssue({ code: 'custom', path: ['workflowId'], message: 'Choose a workflow' });
  });
export type AutomationActionDef = z.output<typeof automationActionSchema>;
export type AutomationActionKind = AutomationActionDef['kind'];

export const automationInputSchema = z.object({
  name: z.string().trim().min(1, 'Give a name').max(200),
  description: z.string().max(5000).optional(),
  projectId: uuid.nullable().optional(),
  enabled: z.boolean().optional(),
  trigger: automationTriggerSchema,
  actions: z.array(automationActionSchema).min(1, 'Add at least one action').max(10).superRefine(uniqueIds),
  ownerId: uuid.optional(),
  dedupeKey: z.string().max(500).optional(),
  catalogSlug: z.string().max(64).nullable().optional(),
  runWhere: runWhereSchema.optional(),
});
export type AutomationInput = z.output<typeof automationInputSchema>;
export type AutomationInputBody = z.input<typeof automationInputSchema>;

export const automationPatchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  projectId: uuid.nullable().optional(),
  enabled: z.boolean().optional(),
  trigger: automationTriggerSchema.optional(),
  actions: z.array(automationActionSchema).min(1).max(10).superRefine(uniqueIds).optional(),
  ownerId: uuid.optional(),
  dedupeKey: z.string().max(500).optional(),
  runWhere: runWhereSchema.optional(),
});
export type AutomationPatch = z.output<typeof automationPatchSchema>;
