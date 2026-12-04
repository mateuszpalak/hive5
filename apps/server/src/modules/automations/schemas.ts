import { z } from 'zod';
import { AUTOMATION_POLL_MAX_INTERVAL_SECONDS, AUTOMATION_POLL_MIN_INTERVAL_SECONDS, jsonObjectSchema, runWhereSchema } from '@hive/contracts';
import { INTERNAL_EVENTS } from './catalog.ts';
import { validateFilter } from './filter.ts';
import { validateSchedule } from './schedule.ts';
import type { AutomationActionDef, AutomationInput, AutomationTriggerDef } from './types.ts';

const uuid = z.string().uuid();
/** a uuid or a template like "{{projectId}}" (or empty) */
const idOrTemplate = z
  .string()
  .max(200)
  .refine((v) => v === '' || /^[0-9a-f-]{36}$/i.test(v) || /\{\{.+\}\}/.test(v), 'An identifier or a {{…}} variable is required');
const uniqueIds = (actions: { id?: string | undefined }[], ctx: z.RefinementCtx) => {
  const ids = actions.flatMap((a) => (a.id ? [a.id] : []));
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Duplicate action ids' });
};
const jsonObject = jsonObjectSchema;
const filterSchema = jsonObject.superRefine((f, ctx) => {
  for (const message of validateFilter(f)) ctx.addIssue({ code: 'custom', message });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time in the HH:MM format');

export const schedulePresetSchema = z.discriminatedUnion('type', [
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

const INTERNAL_EVENT_NAMES = new Set(INTERNAL_EVENTS.map((e) => e.event));
const eventName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9_.*-]+$/i, 'Invalid event name');

export const triggerSchema: z.ZodType<AutomationTriggerDef> = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('schedule'),
      cron: z.string().trim().max(120).default(''),
      timezone: z.string().max(64).optional(),
      preset: schedulePresetSchema.optional(),
      catchUp: z.enum(['skip', 'once', 'all']).optional(),
    }),
    z.object({
      kind: z.literal('poll'),
      source: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9-]+$/),
      event: eventName,
      intervalSeconds: z
        .number()
        .int()
        .min(AUTOMATION_POLL_MIN_INTERVAL_SECONDS, `Polling interval: at least ${AUTOMATION_POLL_MIN_INTERVAL_SECONDS} s`)
        .max(AUTOMATION_POLL_MAX_INTERVAL_SECONDS, 'Polling interval: at most 7 days'),
      params: jsonObject.optional(),
      dedupeKey: z.string().max(500).optional(),
      filter: filterSchema.optional(),
    }),
    z.object({
      kind: z.literal('webhook'),
      source: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9-]+$/),
      event: eventName,
      filter: filterSchema.optional(),
    }),
    z.object({
      kind: z.literal('event'),
      // only the documented internal events (exact names, no wildcards); see engine TRIGGERABLE_EVENTS
      event: z
        .string()
        .trim()
        .refine((e) => INTERNAL_EVENT_NAMES.has(e), 'This event cannot trigger automations'),
      filter: filterSchema.optional(),
    }),
  ])
  .superRefine((t, ctx) => {
    if (t.kind !== 'schedule') return;
    if (t.preset && t.preset.type !== 'cron') return; // compiled from the preset
    const err = validateSchedule({ kind: 'schedule', cron: t.cron, ...(t.timezone ? { timezone: t.timezone } : {}) });
    if (err) ctx.addIssue({ code: 'custom', path: ['cron'], message: err });
  });

const text = (max: number) => z.string().max(max);
const actionId = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'Action id: letters, digits and _')
  .max(40)
  .optional();

export const actionSchema: z.ZodType<AutomationActionDef> = z
  .discriminatedUnion('kind', [
    z.object({
      id: actionId,
      kind: z.literal('run_agent'),
      agentId: z.union([uuid, z.literal('')]).default(''),
      agentSlug: z.string().max(64).optional(),
      instruction: text(20_000).trim().min(1, 'Give an instruction for the agent'),
      postToChannelId: idOrTemplate.optional(),
      wait: z.boolean().optional(),
      noChangesMarker: z.string().max(100).optional(),
      /** ignored since D65 (accepted so older definitions and catalog items still parse) */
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
      context: jsonObject.optional(),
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

export const automationInputSchema: z.ZodType<AutomationInput> = z.object({
  name: z.string().trim().min(1, 'Give a name').max(200),
  description: z.string().max(5000).optional(),
  projectId: uuid.nullable().optional(),
  enabled: z.boolean().optional(),
  trigger: triggerSchema,
  actions: z.array(actionSchema).min(1, 'Add at least one action').max(10).superRefine(uniqueIds),
  ownerId: uuid.optional(),
  dedupeKey: z.string().max(500).optional(),
  catalogSlug: z.string().max(64).nullable().optional(),
  /** PLQ-574 (D60, b2): one device of the owner, or null / 'my-device' = any online device of the owner */
  runWhere: runWhereSchema.optional(),
});

export const automationPatchSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).optional(),
  projectId: uuid.nullable().optional(),
  enabled: z.boolean().optional(),
  trigger: triggerSchema.optional(),
  actions: z.array(actionSchema).min(1).max(10).superRefine(uniqueIds).optional(),
  ownerId: uuid.optional(),
  dedupeKey: z.string().max(500).optional(),
  /** PLQ-574 (D60, b2): one device of the owner, or null / 'my-device' = any online device of the owner */
  runWhere: runWhereSchema.optional(),
});
export type AutomationPatch = z.infer<typeof automationPatchSchema>;
