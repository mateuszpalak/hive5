import { z } from 'zod';

export const idSchema = z.string().min(1).max(200);
export const isoDateSchema = z.string().min(1).max(64);

function includes<const V extends readonly string[]>(values: V, value: string): value is V[number] {
  return values.includes(value);
}

export function tolerantEnum<const V extends readonly [string, ...string[]], const F extends V[number] | null>(values: V, fallback: F) {
  return z
    .string()
    .max(200)
    .transform((v): V[number] | F => (includes(values, v) ? v : fallback));
}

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

export function unvalidatedObject<T>() {
  return z.custom<T>(isObject, 'Expected an object');
}

export function knownKindArray<S extends z.ZodType, const K extends readonly [string, ...string[]]>(item: S, key: string, kinds: K) {
  return z
    .array(z.unknown())
    .transform((items) => items.filter((i) => hasKnownKind(i, key, kinds)))
    .pipe(z.array(item));
}

export function conforms<T>() {
  return (schema: z.ZodType<T>): z.ZodType<T> => schema;
}

export interface ContractIssue {
  path: string;
  message: string;
}

export const MAX_CONTRACT_ISSUES = 10;

export function contractIssues(error: z.ZodError): ContractIssue[] {
  return error.issues.slice(0, MAX_CONTRACT_ISSUES).map((i) => ({ path: i.path.map(String).join('.').slice(0, 200), message: i.message.slice(0, 200) }));
}
