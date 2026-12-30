import { isDeepStrictEqual } from 'node:util';
import type { AutomationActionDef, AutomationDef, AutomationTriggerDef } from './types.ts';

export interface CatalogDefinition {
  name: string;
  description: string;
  projectId: string | null;
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
}

export type SettingJustChosen = (value: unknown) => boolean;

const FIELD_GROUPS: readonly (readonly string[])[] = [
  ['agentId', 'agentSlug'],
  ['workflowId', 'workflowSlug'],
  ['postToChannelId', 'replyToOwnerDm'],
];

function comparable(value: unknown): unknown {
  if (typeof value === 'string') return value.trim() || undefined;
  if (value === null || value === false) return undefined;
  if (Array.isArray(value)) return value.length > 0 ? value.map(comparable) : undefined;
  if (typeof value !== 'object') return value;
  const entries = Object.entries(value)
    .map(([key, v]) => [key, comparable(v)] as const)
    .filter(([, v]) => v !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(comparable(a), comparable(b));

function takesNext(base: unknown, current: unknown, next: unknown, chosen: boolean): boolean {
  return !same(base, next) && (chosen || same(base, current));
}

function mergeAction(base: AutomationActionDef | undefined, current: AutomationActionDef, next: AutomationActionDef, justChosen: SettingJustChosen): AutomationActionDef {
  if (current.kind !== next.kind) return base && same(base, current) ? next : current;
  const before: Record<string, unknown> = base?.kind === next.kind ? { ...base } : {};
  const now: Record<string, unknown> = { ...current };
  const after: Record<string, unknown> = { ...next };
  const merged: Record<string, unknown> = { ...now };
  const keys = new Set([...Object.keys(before), ...Object.keys(now), ...Object.keys(after)]);
  const pick = (from: Record<string, unknown>, group: readonly string[]) => Object.fromEntries(group.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));
  for (const key of keys) {
    if (key === 'id' || key === 'kind') continue;
    const group = FIELD_GROUPS.find((fields) => fields.includes(key)) ?? [key];
    if (group.length > 1 && key !== group.find((field) => keys.has(field))) continue;
    const chosen = group.some((field) => justChosen(after[field]));
    if (base ? !takesNext(pick(before, group), pick(now, group), pick(after, group), chosen) : !chosen) continue;
    for (const field of group) delete merged[field];
    Object.assign(merged, pick(after, group));
  }
  return merged as AutomationActionDef;
}

const keyOf = (action: AutomationActionDef, index: number): string => action.id ?? `#${index}`;
const kinds = (actions: AutomationActionDef[]) => actions.map((action) => action.kind);
const byKey = (actions: AutomationActionDef[]) => new Map(actions.map((action, i) => [keyOf(action, i), action]));

function canMatch(catalog: AutomationActionDef[], current: AutomationActionDef[]): boolean {
  return catalog.every((action) => action.id) || same(kinds(catalog), kinds(current));
}

function mergeActions(base: AutomationActionDef[] | undefined, current: AutomationActionDef[], next: AutomationActionDef[], justChosen: SettingJustChosen): AutomationActionDef[] {
  if (base && same(base, current)) return next;
  if (!canMatch(base ?? next, current) || !canMatch(next, current)) return current;
  const before = byKey(base ?? []);
  const after = byKey(next);
  const merged = current.flatMap((action, i) => {
    const key = keyOf(action, i);
    const old = before.get(key);
    const fresh = after.get(key);
    if (fresh) return [{ key, action: mergeAction(old, action, fresh, justChosen) }];
    return old && same(old, action) ? [] : [{ key, action }];
  });
  if (!base) return merged.map((m) => m.action);
  let position = 0;
  for (const [key, action] of after) {
    const at = merged.findIndex((m) => m.key === key);
    if (at >= 0) position = at + 1;
    else if (!before.has(key)) merged.splice(position++, 0, { key, action });
  }
  return merged.map((m) => m.action);
}

export function mergeCatalogDefinition(base: CatalogDefinition | null, current: AutomationDef, next: CatalogDefinition, justChosen: SettingJustChosen = () => false): CatalogDefinition {
  const choose = <K extends 'name' | 'description' | 'projectId' | 'trigger'>(key: K): CatalogDefinition[K] => {
    const now = current[key] as CatalogDefinition[K];
    if (!base) return justChosen(next[key]) ? next[key] : now;
    return takesNext(base[key], now, next[key], justChosen(next[key])) ? next[key] : now;
  };
  return {
    name: choose('name'),
    description: choose('description') ?? '',
    projectId: choose('projectId') ?? null,
    trigger: choose('trigger'),
    actions: mergeActions(base?.actions, current.actions, next.actions, justChosen),
  };
}
