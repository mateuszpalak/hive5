import { z } from 'zod';
import type { Json, JsonObject } from './primitives.ts';

export const jsonValueSchema: z.ZodType<Json> = z.json();
export const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), jsonValueSchema);

type JsonPrimitive = string | number | boolean | null | undefined;

export type JsonCompatible<T> = T extends JsonPrimitive
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends readonly (infer U)[]
      ? readonly JsonCompatible<U>[]
      : T extends object
        ? { [K in keyof T]: JsonCompatible<T[K]> }
        : never;

export function toJsonObject<T extends object>(value: T & JsonCompatible<T>): JsonObject {
  return value as JsonObject;
}

export function toJson<T>(value: T & JsonCompatible<T>): Json {
  return value as Json;
}
