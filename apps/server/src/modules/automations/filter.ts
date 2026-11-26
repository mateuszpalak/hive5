import type { Json, JsonObject } from '@hive/contracts';
import { checkPattern, regexSandbox } from './safe-regex.ts';
import { getPath } from './template.ts';

/**
 * Trigger filters: a JSON object whose keys are dot paths into the trigger payload and whose
 * values are either a literal (equality) or an operator object. All entries must match (AND).
 *
 *   { "issue.level": "error" }                                    equality (strings case-insensitive)
 *   { "issue.level": ["error", "fatal"] }                         one of
 *   { "message.body": { "$contains": "deploy" } }                 substring, case/diacritics-insensitive
 *   { "pr.title": { "$regex": "^feat" } }                         regular expression (case-insensitive)
 *   { "task.assignee": { "$exists": true } }                      presence
 *   { "issue.count": { "$gte": 10 } }                             numeric comparisons ($gt $gte $lt $lte)
 *   { "pr.draft": { "$ne": true } }                               inequality
 *   { "$or": [ { "a": 1 }, { "b": 2 } ] }                         any of the sub-filters
 */

export const FILTER_OPERATORS = ['$eq', '$ne', '$in', '$nin', '$contains', '$regex', '$exists', '$gt', '$gte', '$lt', '$lte'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

const OPERATOR_SET = new Set<string>(FILTER_OPERATORS);

/** Lowercase and strip diacritics (ą → a, ł → l) for forgiving text matching. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .toLowerCase();
}

function isOperatorObject(value: Json): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 && Object.keys(value).every((k) => OPERATOR_SET.has(k));
}

function looseEquals(actual: unknown, expected: Json): boolean {
  if (typeof actual === 'string' && typeof expected === 'string') return normalizeText(actual) === normalizeText(expected);
  if (typeof actual === 'number' && typeof expected === 'string' && expected.trim() !== '' && !Number.isNaN(Number(expected))) return actual === Number(expected);
  if (typeof actual === 'boolean' && typeof expected === 'string') return String(actual) === expected.toLowerCase();
  if (Array.isArray(actual)) return actual.some((a) => looseEquals(a, expected));
  if (expected === null) return actual === null || actual === undefined;
  if (typeof expected === 'object') return JSON.stringify(actual) === JSON.stringify(expected);
  return actual === expected;
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

function matchOperator(actual: unknown, op: string, arg: Json): boolean {
  switch (op) {
    case '$eq':
      return looseEquals(actual, arg);
    case '$ne':
      return !looseEquals(actual, arg);
    case '$in':
      return Array.isArray(arg) && arg.some((a) => looseEquals(actual, a));
    case '$nin':
      return !Array.isArray(arg) || !arg.some((a) => looseEquals(actual, a));
    case '$contains': {
      if (actual === undefined || actual === null) return false;
      const needle = normalizeText(String(arg));
      if (Array.isArray(actual)) return actual.some((a) => normalizeText(String(a)).includes(needle));
      return normalizeText(typeof actual === 'string' ? actual : JSON.stringify(actual)).includes(needle);
    }
    case '$regex': {
      if (typeof actual !== 'string' || typeof arg !== 'string') return false;
      // never on the main thread: member-supplied patterns could backtrack for minutes
      return regexSandbox.test(arg, actual);
    }
    case '$exists': {
      const present = actual !== undefined && actual !== null && actual !== '';
      return arg === false || arg === 'false' ? !present : present;
    }
    case '$gt':
    case '$gte':
    case '$lt':
    case '$lte': {
      const a = toNumber(actual);
      const b = toNumber(arg);
      if (a === null || b === null) return false;
      return op === '$gt' ? a > b : op === '$gte' ? a >= b : op === '$lt' ? a < b : a <= b;
    }
    default:
      return false;
  }
}

/** Does the payload satisfy the filter? An empty/missing filter always matches. */
export function matchesFilter(filter: JsonObject | undefined | null, payload: unknown): boolean {
  if (!filter) return true;
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') {
      if (!Array.isArray(expected) || expected.length === 0) continue;
      const any = expected.some((sub) => sub && typeof sub === 'object' && !Array.isArray(sub) && matchesFilter(sub, payload));
      if (!any) return false;
      continue;
    }
    const actual = getPath(payload, key);
    if (isOperatorObject(expected)) {
      for (const [op, arg] of Object.entries(expected)) if (!matchOperator(actual, op, arg)) return false;
    } else if (Array.isArray(expected)) {
      if (!expected.some((e) => looseEquals(actual, e))) return false;
    } else if (!looseEquals(actual, expected)) {
      return false;
    }
  }
  return true;
}

/** Validate filter syntax (unknown operators, bad regexes) → list of Polish error messages. */
export function validateFilter(filter: JsonObject | undefined): string[] {
  const errors: string[] = [];
  if (!filter) return errors;
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or') {
      if (!Array.isArray(value)) errors.push('$or musi być listą filtrów');
      else for (const sub of value) if (sub && typeof sub === 'object' && !Array.isArray(sub)) errors.push(...validateFilter(sub));
      continue;
    }
    if (key.startsWith('$')) {
      errors.push(`Nieznany operator na najwyższym poziomie: ${key}`);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [op, arg] of Object.entries(value)) {
        if (!op.startsWith('$')) continue; // plain object equality
        if (!OPERATOR_SET.has(op)) errors.push(`Nieznany operator ${op} dla „${key}”`);
        if (op === '$regex') {
          const problem = checkPattern(String(arg));
          if (problem) errors.push(`${problem} („${key}”)`);
        }
      }
    }
  }
  return errors;
}

/** Match "pull_request.opened" against patterns like "pull_request.*", "*" or exact names. */
export function matchesEventName(pattern: string, event: string): boolean {
  if (pattern === '*' || pattern === event) return true;
  if (pattern.endsWith('.*')) return event.startsWith(pattern.slice(0, -1));
  return false;
}
