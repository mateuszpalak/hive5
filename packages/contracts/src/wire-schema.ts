import { z } from 'zod';

/**
 * PLQ-422 — building blocks for response schemas that stay forward compatible.
 *
 * Responses are parsed by the client (`api.get(path, schema)` in apps/web). A newer server may add
 * fields and enum values; an older one may omit optional fields. The rules:
 *
 * - objects are loose (`z.looseObject`): unknown fields pass through untouched, so data the client
 *   does not know survives a read-modify-write round trip;
 * - an enum a newer server may extend is a `tolerantEnum` with a documented, conservative fallback
 *   (an unknown approval status reads as „cancelled”, never as „pending”);
 * - an optional sub-object that fails to parse is dropped (`droppable`) instead of failing the page;
 * - sub-objects the client only passes along are `unvalidatedObject<T>()`: checked to be an object,
 *   typed as `T`, contents not validated — the typed escape hatch for deep shapes.
 *
 * Every response schema is checked against its contract interface with `conforms<T>()`, so changing
 * an interface without its schema (or the other way round) fails `tsc`.
 */

export const idSchema = z.string().min(1).max(200);
export const isoDateSchema = z.string().min(1).max(64);

function includes<const V extends readonly string[]>(values: V, value: string): value is V[number] {
  return values.includes(value);
}

/** an enum value; values this client does not know become `fallback` instead of failing the parse */
export function tolerantEnum<const V extends readonly [string, ...string[]], const F extends V[number] | null>(values: V, fallback: F) {
  return z
    .string()
    .max(200)
    .transform((v): V[number] | F => (includes(values, v) ? v : fallback));
}

/** an optional sub-object: absent, or present and valid — an invalid one is dropped (undefined) */
export function droppable<S extends z.ZodType>(schema: S) {
  return z
    .unknown()
    .transform((v): z.output<S> | undefined => {
      if (v === undefined) return undefined;
      const r = schema.safeParse(v);
      return r.success ? r.data : undefined;
    })
    .optional();
}

function isObject(v: unknown): v is object {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasKnownKind(item: unknown, key: string, kinds: readonly string[]): boolean {
  if (!isObject(item)) return true;
  const kind: unknown = Reflect.get(item, key);
  return typeof kind === 'string' && kinds.includes(kind);
}

/** typed escape hatch for nested shapes: must be a JSON object, contents are not validated */
export function unvalidatedObject<T>() {
  return z.custom<T>(isObject, 'Oczekiwano obiektu');
}

/**
 * A list of items discriminated by `key`; items whose `key` this client does not know are skipped
 * (a newer server's new event / row kind), known ones must match `item`.
 */
export function knownKindArray<S extends z.ZodType, const K extends readonly [string, ...string[]]>(item: S, key: string, kinds: K) {
  return z
    .array(z.unknown())
    .transform((items) => items.filter((i) => hasKnownKind(i, key, kinds)))
    .pipe(z.array(item));
}

/**
 * Compile-time check that a schema's output is assignable to the contract type `T`, and the schema
 * typed as producing exactly `T` (callers get the contract interface, not the inferred shape):
 * `export const meResponseSchema = conforms<MeResponse>()(z.looseObject({ … }))`.
 */
export function conforms<T>() {
  return (schema: z.ZodType<T>): z.ZodType<T> => schema;
}

/** one problem in a response, for logs and the error details (bounded) */
export interface ContractIssue {
  /** dotted path, e.g. `agents.0.status` ('' = the whole body) */
  path: string;
  message: string;
}

export const MAX_CONTRACT_ISSUES = 10;

export function contractIssues(error: z.ZodError): ContractIssue[] {
  return error.issues.slice(0, MAX_CONTRACT_ISSUES).map((i) => ({ path: i.path.map(String).join('.').slice(0, 200), message: i.message.slice(0, 200) }));
}
