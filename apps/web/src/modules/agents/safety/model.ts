import {
  agentChainLimitsSchema,
  effectiveEgress,
  type AgentChainSettings,
  type AutonomyLevel,
  type AutonomySetting,
  type AutonomyView,
  type EgressOrgPolicy,
  type EgressSettingsResponse,
  type GateRuleSet,
  type GateRulesResponse,
  type Id,
} from '@hive/contracts';
import type { SafetyPreset } from './presets';

export type OrgLevel = Exclude<AutonomyLevel, 'full'>;
export type NetworkRestriction = 'open' | 'default' | 'binding';

export const SAFETY_PARTS = ['autonomy', 'brake', 'network', 'gates'] as const;
export type SafetyPart = (typeof SAFETY_PARTS)[number];

export interface SafetySnapshot {
  autonomy: AutonomyView;
  brake: AgentChainSettings;
  network: EgressSettingsResponse;
  gates: GateRulesResponse | null;
}

export interface SafetyValues {
  level: AutonomyLevel;
  maxRuns: number;
  maxFiveHourPercent: number;
  restriction: NetworkRestriction;
  includeDefaults: boolean;
  agentExtraDomains: boolean;
  agentFullAccess: boolean;
  minApprovals: number | null;
  independentReview: boolean;
}
export type SafetyTarget = SafetyValues & { level: OrgLevel };
export type SafetyField = keyof SafetyValues;

const FIELDS_OF_PART = {
  autonomy: ['level'],
  brake: ['maxRuns', 'maxFiveHourPercent'],
  network: ['restriction', 'includeDefaults', 'agentExtraDomains', 'agentFullAccess'],
  gates: ['minApprovals', 'independentReview'],
} as const satisfies Record<SafetyPart, readonly SafetyField[]>;
const FIELDS: readonly SafetyField[] = SAFETY_PARTS.flatMap((part) => FIELDS_OF_PART[part]);

const RESTRICTION_ORDER: readonly NetworkRestriction[] = ['open', 'default', 'binding'];

const FREEDOM: { readonly [F in SafetyField]: (value: SafetyValues[F]) => number } = {
  level: (v) => (v === 'ask' ? 0 : 1),
  maxRuns: (v) => v,
  maxFiveHourPercent: (v) => v,
  restriction: (v) => -RESTRICTION_ORDER.indexOf(v),
  includeDefaults: Number,
  agentExtraDomains: Number,
  agentFullAccess: Number,
  minApprovals: (v) => -(v ?? 0),
  independentReview: (v) => -Number(v),
};

export interface SafetyRow {
  field: SafetyField;
  before: SafetyValues;
  after: SafetyValues;
  changed: boolean;
  looser: boolean;
}

export function sharedOrgSetting(view: AutonomyView): AutonomySetting | null {
  return view.settings.find((s) => s.scope === 'org' && s.userId === null) ?? null;
}

function restrictionOf(data: EgressSettingsResponse): NetworkRestriction {
  if (!effectiveEgress(data.org, null).restricted) return 'open';
  return data.updatedAt === null ? 'default' : 'binding';
}

export function currentValues({ autonomy, brake, network, gates }: SafetySnapshot): SafetyValues {
  return {
    level: sharedOrgSetting(autonomy)?.level ?? 'ask',
    maxRuns: brake.org.maxRuns,
    maxFiveHourPercent: brake.org.maxFiveHourPercent,
    restriction: restrictionOf(network),
    includeDefaults: network.org.includeDefaults,
    agentExtraDomains: network.org.agentExtraDomains,
    agentFullAccess: network.org.agentFullAccess,
    minApprovals: gates?.org?.rules.minApprovals ?? null,
    independentReview: gates?.org?.rules.independentReview === true,
  };
}

const offeredLevel = (level: AutonomyLevel): OrgLevel => (level === 'full' ? 'auto' : level);

export const targetFrom = (current: SafetyValues): SafetyTarget => ({ ...current, level: offeredLevel(current.level) });

export function applyPreset(current: SafetyValues, preset: SafetyPreset, hasGates: boolean): SafetyTarget {
  const stricter = RESTRICTION_ORDER.indexOf(current.restriction) > RESTRICTION_ORDER.indexOf(preset.minimumRestriction);
  return {
    ...current,
    ...preset.brake,
    ...preset.agentPermissions,
    level: preset.level,
    restriction: stricter ? current.restriction : preset.minimumRestriction,
    independentReview: current.independentReview || (hasGates && preset.independentReview === 'require'),
  };
}

export function whatSavingSets(current: SafetyValues, target: SafetyTarget): SafetyTarget {
  if (target.restriction !== 'default') return target;
  const staysUnsaved = current.restriction === 'default' && FIELDS_OF_PART.network.every((field) => current[field] === target[field]);
  return staysUnsaved ? target : { ...target, restriction: 'binding' };
}

function compared<F extends SafetyField>(field: F, before: SafetyValues, after: SafetyValues): SafetyRow {
  return { field, before, after, changed: before[field] !== after[field], looser: FREEDOM[field](after[field]) > FREEDOM[field](before[field]) };
}

export function rowsOf(part: SafetyPart, before: SafetyValues, after: SafetyValues): SafetyRow[] {
  return FIELDS_OF_PART[part].map((field) => compared(field, before, after));
}

export function changedParts(before: SafetyValues, after: SafetyValues): SafetyPart[] {
  return SAFETY_PARTS.filter((part) => FIELDS_OF_PART[part].some((field) => before[field] !== after[field]));
}

export const keepCurrent = (target: SafetyTarget, field: SafetyField, current: SafetyValues): SafetyTarget => {
  const values = targetFrom(current);
  return { ...target, [field]: values[field] };
};

export function followOthers(known: SafetyValues, fresh: SafetyValues, target: SafetyTarget): { target: SafetyTarget; parts: SafetyPart[] } {
  const wanted = targetFrom(known);
  const moved = FIELDS.filter((field) => known[field] !== fresh[field] && target[field] !== fresh[field]);
  const untouched = moved.filter((field) => target[field] === wanted[field]);
  return {
    target: untouched.reduce((next, field) => keepCurrent(next, field, fresh), target),
    parts: SAFETY_PARTS.filter((part) => FIELDS_OF_PART[part].some((field) => moved.includes(field))),
  };
}

export const brakeIsValid = ({ maxRuns, maxFiveHourPercent }: SafetyValues): boolean => agentChainLimitsSchema.safeParse({ maxRuns, maxFiveHourPercent }).success;
export const gatesAreValid = ({ minApprovals }: SafetyValues): boolean => minApprovals === null || (Number.isInteger(minApprovals) && minApprovals >= 1 && minApprovals <= 20);

export function networkBody(stored: EgressOrgPolicy, target: SafetyTarget): EgressOrgPolicy {
  const { includeDefaults, agentExtraDomains, agentFullAccess, restriction } = target;
  return { ...stored, includeDefaults, agentExtraDomains, agentFullAccess, enforced: restriction !== 'open' };
}

export function gateRulesBody(stored: GateRuleSet | undefined, target: SafetyTarget): GateRuleSet {
  const { minApprovals: _approvals, independentReview: _review, ...others } = stored ?? {};
  return { ...others, ...(target.minApprovals === null ? {} : { minApprovals: target.minApprovals }), ...(target.independentReview ? { independentReview: true } : {}) };
}

export function autonomyBody(orgId: Id, target: SafetyTarget) {
  return { scope: 'org' as const, scopeId: orgId, level: target.level, forEveryone: true };
}
