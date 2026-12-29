import { CATCH_UP_OPTIONS, DEFAULT_TIMEZONE, FILTER_OPS, ACTION_LABEL, describeAction, describeTrigger, draftTrigger, filterToRows, parseFilterJson, validateDraft, type Draft } from '../logic';
import type { AutomationActionDef, AutomationDef, AutomationOptions } from '../types';
import { automationsMessages } from '../messages';
import { automationsListMessages } from '../list.messages';
import { wizardMessages } from './wizard.messages';

const { t } = wizardMessages;
const { t: tr } = automationsMessages;

export const STEPS = ['when', 'what', 'check'] as const;
export type StepId = (typeof STEPS)[number];
export type DraftErrors = Record<string, string>;

const NAME_LIMIT = 100;

export function stepOfError(key: string): StepId {
  if (key === 'name') return 'check';
  return key.startsWith('action') ? 'what' : 'when';
}

export function errorsOf(step: StepId, errors: DraftErrors): string[] {
  return Object.entries(errors)
    .filter(([key]) => stepOfError(key) === step)
    .map(([, text]) => text);
}

export function firstStepWithError(errors: DraftErrors): StepId | null {
  return STEPS.find((step) => errorsOf(step, errors).length > 0) ?? null;
}

function missingChoice(action: AutomationActionDef, options: AutomationOptions): string | null {
  if (action.kind === 'run_agent' && !action.agentId && action.agentSlug && options.agents && !options.agents.some((a) => a.slug === action.agentSlug)) return tr('validate.agent');
  if (action.kind === 'run_workflow' && !action.workflowId && action.workflowSlug && options.workflows && !options.workflows.some((w) => w.slug === action.workflowSlug))
    return tr('validate.workflow');
  return null;
}

export function wizardErrors(draft: Draft, options: AutomationOptions | undefined): DraftErrors {
  const errors = validateDraft(draft);
  if (!options) return errors;
  draft.actions.forEach((action, i) => {
    const missing = missingChoice(action, options);
    if (missing) errors[`action.${i}`] ??= missing;
  });
  return errors;
}

export function needsSetup(automation: Pick<AutomationDef, 'catalogSlug' | 'configMissing' | 'enabled' | 'lastRunAt'>): boolean {
  return !!automation.catalogSlug && !automation.enabled && !automation.lastRunAt && (automation.configMissing?.length ?? 0) > 0;
}

export function triggerText(draft: Draft, options: AutomationOptions | undefined): string {
  return describeTrigger(draftTrigger({ ...draft, filters: [], filterJson: null }), options);
}

export function conditionSummary(draft: Draft): string | null {
  if (draft.triggerKind === 'schedule') return null;
  const parsed = draft.filterJson === null ? null : parseFilterJson(draft.filterJson);
  const rows = parsed ? (parsed.ok ? filterToRows(parsed.filter) : null) : draft.filters.filter((r) => r.path.trim());
  if (!rows) return automationsListMessages.t('conditionCustom');
  if (rows.length === 0) return null;
  return rows.map((r) => [r.path, FILTER_OPS.find((o) => o.op === r.op)?.label ?? r.op, r.op === 'exists' ? '' : r.value].filter(Boolean).join(' ')).join(', ');
}

export type NameLookup = NonNullable<Parameters<typeof describeAction>[1]>;

function shortAction(action: AutomationActionDef, lookup: NameLookup): string {
  if (action.kind === 'create_task') return ACTION_LABEL[action.kind];
  if (action.kind === 'run_agent') {
    if (!action.agentId && !action.agentSlug) return ACTION_LABEL[action.kind];
    return describeAction({ ...action, replyToOwnerDm: false, postToChannelId: '' }, lookup);
  }
  if (action.kind === 'run_workflow' && !action.workflowId && !action.workflowSlug) return ACTION_LABEL[action.kind];
  if (action.kind === 'post_message' && !action.channelId) return ACTION_LABEL[action.kind];
  return describeAction(action, lookup);
}

const triggerFields = (d: Draft) => JSON.stringify([d.triggerKind, d.schedule.preset, d.schedule.time, d.schedule.minutes, d.schedule.cron, d.webhook, d.poll, d.event]);

export function suggestName(draft: Draft, start: Draft, options: AutomationOptions | undefined, lookup: NameLookup): string {
  if (start.name && triggerFields(start) === triggerFields(draft)) return start.name;
  const first = draft.actions[0];
  const name = first ? `${triggerText(draft, options)} → ${shortAction(first, lookup)}` : triggerText(draft, options);
  return name.slice(0, NAME_LIMIT);
}

export function isDefaultDevice(runWhere: string | null | undefined): boolean {
  return !runWhere || runWhere === 'my-device';
}

export function advancedChanges(draft: Draft, deviceName: string | undefined): string[] {
  const { schedule } = draft;
  const scheduled = draft.triggerKind === 'schedule';
  const policy = CATCH_UP_OPTIONS.find((o) => o.value === schedule.catchUp)?.label ?? schedule.catchUp;
  return [
    ...(scheduled && schedule.timezone !== DEFAULT_TIMEZONE ? [t('advanced.timezone', { zone: schedule.timezone })] : []),
    ...(scheduled && schedule.catchUp !== 'once' ? [t('advanced.catchUp', { policy: policy.toLowerCase() })] : []),
    ...(isDefaultDevice(draft.runWhere) ? [] : [t('advanced.runWhere', { device: deviceName ?? t('chosenDevice') })]),
    ...(!scheduled && draft.dedupeKey.trim() ? [t('advanced.dedupeKey', { key: draft.dedupeKey.trim() })] : []),
    ...(draft.description.trim() ? [t('advanced.description')] : []),
  ];
}
