import type { ProviderLimitWindow, ProviderLimits } from '@hive/contracts';

/**
 * Plan usage limits of a claude.ai subscription.
 *
 * Source 1 (pull): the Agent SDK control request `usage_EXPERIMENTAL…` returns
 *   { rate_limits_available, rate_limits: { five_hour: { utilization: 0..100, resets_at: ISO }, seven_day, seven_day_opus, seven_day_sonnet } }.
 * Source 2 (push): `rate_limit_event` messages during a run carry
 *   { rateLimitType, utilization: 0..1, resetsAt: epoch seconds }.
 *
 * Reads are gated per user: a successful read is reused for 4 minutes; failures back off
 * exponentially (5 min → 60 min) and serve the last value marked `stale`.
 */

export const LIMIT_WINDOWS = [
  { id: 'five_hour', label: 'Sesja (5 godzin)' },
  { id: 'seven_day', label: 'Tydzień (wszystkie modele)' },
  { id: 'seven_day_opus', label: 'Tydzień — Opus' },
  { id: 'seven_day_sonnet', label: 'Tydzień — Sonnet' },
] as const;

export type LimitWindowId = (typeof LIMIT_WINDOWS)[number]['id'];

export const USAGE_READ_INTERVAL_MS = 4 * 60_000;
export const USAGE_RETRY_MS = 5 * 60_000;
export const USAGE_RETRY_MAX_MS = 60 * 60_000;

const clampPercent = (v: number) => Math.max(0, Math.min(100, Math.round(v * 10) / 10));

function finite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Normalise the SDK usage response into windows (only those the account has). */
export function normalizeUsage(response: unknown): ProviderLimitWindow[] {
  if (!response || typeof response !== 'object') return [];
  const r = response as { rate_limits_available?: unknown; rate_limits?: unknown };
  if (r.rate_limits_available !== true || !r.rate_limits || typeof r.rate_limits !== 'object') return [];
  const limits = r.rate_limits as Record<string, unknown>;
  const out: ProviderLimitWindow[] = [];
  for (const { id, label } of LIMIT_WINDOWS) {
    const w = limits[id];
    if (!w || typeof w !== 'object') continue;
    const rec = w as Record<string, unknown>;
    const used = finite(rec['utilization']) ?? finite(rec['percent']);
    out.push({ id, label, usedPercent: used === null ? null : clampPercent(used), resetsAt: isoOrNull(rec['resets_at'] ?? rec['resetsAt']) });
  }
  return out;
}

/** Info from a `rate_limit_event` (SDKRateLimitInfo) — only the fields we use. */
export interface RateLimitInfo {
  status?: string;
  rateLimitType?: string;
  utilization?: number;
  resetsAt?: number;
}

/** Merge a pushed rate-limit event into known windows. Returns null when nothing changed. */
export function applyRateLimitInfo(windows: ProviderLimitWindow[], info: RateLimitInfo): ProviderLimitWindow[] | null {
  const def = LIMIT_WINDOWS.find((w) => w.id === info.rateLimitType);
  if (!def) return null;
  const utilization = finite(info.utilization);
  // pushed utilization is a 0..1 fraction (values > 1 are taken as percentages)
  const used = utilization === null ? null : clampPercent(utilization <= 1 ? utilization * 100 : utilization);
  const resetSeconds = finite(info.resetsAt);
  const resetsAt = resetSeconds && resetSeconds > 0 ? new Date(resetSeconds * 1000).toISOString() : null;
  const current = windows.find((w) => w.id === def.id);
  const next: ProviderLimitWindow = {
    id: def.id,
    label: def.label,
    usedPercent: used ?? (info.status === 'rejected' ? 100 : (current?.usedPercent ?? null)),
    resetsAt: resetsAt ?? current?.resetsAt ?? null,
  };
  if (current && current.usedPercent === next.usedPercent && current.resetsAt === next.resetsAt) return null;
  const merged = current ? windows.map((w) => (w.id === def.id ? next : w)) : [...windows, next];
  const order = LIMIT_WINDOWS.map((w) => w.id as string);
  return merged.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

interface GateEntry {
  limits: ProviderLimits | null;
  nextReadAt: number;
  failures: number;
  lastError: Error | null;
  inflight: Promise<ProviderLimits> | null;
  generation: number;
}

export class LimitsUnavailableError extends Error {
  override name = 'LimitsUnavailableError';
}

/** Per-user cache + backoff around an expensive usage read. */
export class UsageGate {
  readonly #entries = new Map<string, GateEntry>();
  readonly #now: () => number;

  constructor(opts: { now?: () => number } = {}) {
    this.#now = opts.now ?? Date.now;
  }

  #entry(key: string): GateEntry {
    let e = this.#entries.get(key);
    if (!e) this.#entries.set(key, (e = { limits: null, nextReadAt: 0, failures: 0, lastError: null, inflight: null, generation: 0 }));
    return e;
  }

  /** Cached limits (if any) without triggering a read. */
  peek(key: string): ProviderLimits | null {
    return this.#entries.get(key)?.limits ?? null;
  }

  /**
   * Cached value while fresh; otherwise `read()`. `force` skips the 4-minute cache but still
   * respects the failure backoff. When a read fails the last value is returned as `stale`; with
   * no previous value the error is thrown.
   */
  async get(key: string, read: () => Promise<ProviderLimitWindow[]>, opts: { force?: boolean } = {}): Promise<ProviderLimits> {
    const e = this.#entry(key);
    const now = this.#now();
    const inBackoff = e.failures > 0 && now < e.nextReadAt;
    if (e.limits && (inBackoff || (!opts.force && now < e.nextReadAt))) return e.limits;
    if (inBackoff && !e.limits) throw new LimitsUnavailableError(e.lastError?.message ?? 'Limity są chwilowo niedostępne');
    if (e.inflight) return e.inflight;
    const generation = e.generation;
    const p = (async () => {
      try {
        const windows = await read();
        const limits: ProviderLimits = { provider: 'claude', windows, fetchedAt: new Date(this.#now()).toISOString(), stale: false };
        if (generation === e.generation) {
          e.limits = limits;
          e.failures = 0;
          e.lastError = null;
          e.nextReadAt = this.#now() + USAGE_READ_INTERVAL_MS;
        }
        return limits;
      } catch (err) {
        if (generation !== e.generation) throw err;
        e.failures += 1;
        e.lastError = err instanceof Error ? err : new Error(String(err));
        e.nextReadAt = this.#now() + Math.min(USAGE_RETRY_MS * 2 ** (e.failures - 1), USAGE_RETRY_MAX_MS);
        if (e.limits) return (e.limits = { ...e.limits, stale: true });
        throw new LimitsUnavailableError(e.lastError.message);
      } finally {
        if (generation === e.generation) e.inflight = null;
      }
    })();
    e.inflight = p;
    return p;
  }

  /** Merge a pushed rate-limit event; returns the updated limits (or null when unchanged). */
  push(key: string, info: RateLimitInfo): ProviderLimits | null {
    const e = this.#entry(key);
    const merged = applyRateLimitInfo(e.limits?.windows ?? [], info);
    if (!merged) return null;
    e.limits = { provider: 'claude', windows: merged, fetchedAt: new Date(this.#now()).toISOString(), stale: false };
    return e.limits;
  }

  /** Replace the cached limits with ones read elsewhere (hive-core / device runs). */
  set(key: string, limits: ProviderLimits): void {
    const e = this.#entry(key);
    e.limits = { ...limits, stale: false };
  }

  /** Forget everything about a user (logout / new login). */
  reset(key: string): void {
    const e = this.#entries.get(key);
    if (!e) return;
    e.generation += 1;
    e.limits = null;
    e.failures = 0;
    e.lastError = null;
    e.nextReadAt = 0;
    e.inflight = null;
  }
}
