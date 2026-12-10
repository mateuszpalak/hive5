import type { JsonObject } from '@hive/contracts';

export const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
export const num = (v: unknown, def: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && !Number.isNaN(Number(v)) ? Number(v) : def);

export function toJson(v: unknown): JsonObject[string] {
  if (v === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(v)) as JsonObject[string];
  } catch {
    return String(v);
  }
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}
