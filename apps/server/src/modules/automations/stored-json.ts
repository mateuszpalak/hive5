import { z } from 'zod';
import { automationActionWireSchema, automationRunStepWireSchema, automationTriggerWireSchema, type Id } from '@hive/contracts';
import { decodeJsonArray, decodeJsonColumn, type JsonColumnLog } from '../../sdk.ts';
import type { AutomationActionDef, AutomationTriggerDef, RunStep } from './types.ts';

export const STORED_DEFINITION_INVALID = 'stored definition (trigger or actions) is invalid; edit and save the automation again';

export function storedDefinition(raw: { trigger: unknown; actions: unknown }, log: JsonColumnLog, automationId: Id): { trigger: AutomationTriggerDef; actions: AutomationActionDef[] } | null {
  const trigger = decodeJsonColumn(automationTriggerWireSchema.nullable(), raw.trigger, null, { log, column: 'automations.trigger', rowId: automationId });
  const actions = decodeJsonColumn(z.array(automationActionWireSchema).nullable(), raw.actions, null, { log, column: 'automations.actions', rowId: automationId });
  return trigger && actions ? { trigger, actions } : null;
}

export function storedSteps(raw: unknown, log: JsonColumnLog, runId: Id): RunStep[] {
  return decodeJsonArray(automationRunStepWireSchema, raw, { log, column: 'automation_runs.steps', rowId: runId });
}
