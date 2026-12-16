import type { z } from 'zod';
import {
  automationInputSchema as wireInputSchema,
  automationPatchSchema as wirePatchSchema,
  automationSchedulePresetSchema,
  automationTriggerSchema,
  type AutomationTriggerDef,
} from '@hive/contracts';
import { INTERNAL_EVENTS } from './catalog.ts';
import { validateFilter } from './filter.ts';
import { validateSchedule } from './schedule.ts';

export const schedulePresetSchema = automationSchedulePresetSchema;

const INTERNAL_EVENT_NAMES = new Set(INTERNAL_EVENTS.map((e) => e.event));

function checkTrigger(t: AutomationTriggerDef, ctx: z.RefinementCtx): void {
  if (t.kind !== 'schedule') {
    for (const message of validateFilter(t.filter)) ctx.addIssue({ code: 'custom', path: ['filter'], message });
  }
  if (t.kind === 'event' && !INTERNAL_EVENT_NAMES.has(t.event)) ctx.addIssue({ code: 'custom', path: ['event'], message: 'This event cannot trigger automations' });
  if (t.kind !== 'schedule') return;
  if (t.preset && t.preset.type !== 'cron') return;
  const err = validateSchedule({ kind: 'schedule', cron: t.cron, ...(t.timezone ? { timezone: t.timezone } : {}) });
  if (err) ctx.addIssue({ code: 'custom', path: ['cron'], message: err });
}

const triggerSchema = automationTriggerSchema.superRefine(checkTrigger);

export const automationInputSchema = wireInputSchema.extend({ trigger: triggerSchema });

export const automationPatchSchema = wirePatchSchema.extend({ trigger: triggerSchema.optional() });
export type AutomationPatch = z.infer<typeof automationPatchSchema>;
