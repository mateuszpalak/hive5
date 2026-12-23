import type { Json, JsonObject } from '@hive/contracts';
import type { RegexMatcher } from '../../sdk.ts';
import { checkPattern } from './safe-regex.ts';
import { getPath } from './template.ts';

export const FILTER_OPERATORS = ['$eq', '$ne', '$in', '$nin', '$contains', '$regex', '$exists', '$gt', '$gte', '$lt', '$lte'] as const;
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

const OPERATOR_SET = new Set<string>(FILTER_OPERATORS);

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

async function matchOperator(actual: unknown, op: string, arg: Json, match: RegexMatcher): Promise<boolean> {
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
      return (await match(arg, actual)) === 'match';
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

export async function matchesFilter(filter: JsonObject | undefined | null, payload: unknown, match: RegexMatcher): Promise<boolean> {
  if (!filter) return true;
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') {
      if (!Array.isArray(expected) || expected.length === 0) continue;
      if (!(await matchesAny(expected, payload, match))) return false;
      continue;
    }
    const actual = getPath(payload, key);
    if (isOperatorObject(expected)) {
      for (const [op, arg] of Object.entries(expected)) if (!(await matchOperator(actual, op, arg, match))) return false;
    } else if (Array.isArray(expected)) {
      if (!expected.some((e) => looseEquals(actual, e))) return false;
    } else if (!looseEquals(actual, expected)) {
      return false;
    }
  }
  return true;
}

async function matchesAny(filters: Json[], payload: unknown, match: RegexMatcher): Promise<boolean> {
  for (const sub of filters) {
    if (sub && typeof sub === 'object' && !Array.isArray(sub) && (await matchesFilter(sub, payload, match))) return true;
  }
  return false;
}

export function validateFilter(filter: JsonObject | undefined): string[] {
  const errors: string[] = [];
  if (!filter) return errors;
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or') {
      if (!Array.isArray(value)) errors.push('$or must be a list of filters');
      else for (const sub of value) if (sub && typeof sub === 'object' && !Array.isArray(sub)) errors.push(...validateFilter(sub));
      continue;
    }
    if (key.startsWith('$')) {
      errors.push(`Unknown top-level operator: ${key}`);
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [op, arg] of Object.entries(value)) {
        if (!op.startsWith('$')) continue;
        if (!OPERATOR_SET.has(op)) errors.push(`Unknown operator ${op} for "${key}"`);
        if (op === '$regex') {
          const problem = checkPattern(String(arg));
          if (problem) errors.push(`${problem} ("${key}")`);
        }
      }
    }
  }
  return errors;
}

export function matchesEventName(pattern: string, event: string): boolean {
  if (pattern === '*' || pattern === event) return true;
  if (pattern.endsWith('.*')) return event.startsWith(pattern.slice(0, -1));
  return false;
}
