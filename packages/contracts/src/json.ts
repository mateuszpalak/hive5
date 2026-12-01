import { z } from 'zod';
import type { Json, JsonObject } from './domain.ts';

/**
 * PLQ-517: JSON helpers shared by the server and the web client.
 *
 * - `jsonObjectSchema` validates a JSON object (input to a jsonb column, a request body field).
 * - `toJsonObject(value)` turns a typed object (an interface without an index signature, e.g. a
 *   provenance record) into a `JsonObject` for a jsonb column or a `JsonObject` field. The value is
 *   checked at compile time: every property must be JSON (`undefined` properties are allowed and
 *   dropped by JSON serialization); a function, a `Date`, a `Map` or a class instance fails `tsc`.
 */

export const jsonValueSchema: z.ZodType<Json> = z.json();
export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), jsonValueSchema);

type JsonPrimitive = string | number | boolean | null | undefined;

/** `T` when it serializes to JSON as-is; offending properties become `never` */
export type JsonCompatible<T> = T extends JsonPrimitive
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends readonly (infer U)[]
      ? readonly JsonCompatible<U>[]
      : T extends object
        ? { [K in keyof T]: JsonCompatible<T[K]> }
        : never;

/** a typed object as a JSON object; see the module comment for what the type check proves */
export function toJsonObject<T extends object>(value: T & JsonCompatible<T>): JsonObject {
  // interop cast: interfaces have no index signature, JsonCompatible<T> proves the shape is JSON
  return value as JsonObject;
}

/** a typed value (e.g. an array of interfaces) as a JSON value; same check as `toJsonObject` */
export function toJson<T>(value: T & JsonCompatible<T>): Json {
  // interop cast: see toJsonObject
  return value as Json;
}
