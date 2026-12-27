import type { JsonObject } from '@hive/contracts';

export const TRUSTED_CI_KEY = 'ciTarget';

export const ENGINE_CONTEXT_KEYS: ReadonlySet<string> = new Set(['task', 'project', TRUSTED_CI_KEY, 'stepExecutors']);

export function callerContext(values: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !ENGINE_CONTEXT_KEYS.has(key)));
}
