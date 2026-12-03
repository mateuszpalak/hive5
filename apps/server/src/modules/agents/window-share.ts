import type { Id, ProviderLimits, ProvidersService } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

/**
 * The payer's 5-hour window per provider, as the budgets that count it read it: the chain brake
 * (D19, D40: one chain, its share since the chain started) and the flow budget (D57: one flow, its
 * share summed over every window since the flow started, `tallyWindowShare`).
 */

export interface FiveHourReading {
  usedPercent: number;
  resetsAt: string | null;
}

/** an agent without a provider (or an unknown agent) runs on Claude */
export const DEFAULT_PROVIDER = 'claude';

export function createWindowReader(db: Queryable, providers: Pick<ProvidersService, 'latestLimits' | 'limits'>) {
  return {
    /**
     * The payer's 5-hour window of `provider`: the stored reading, or (when there is none, or it is
     * stale) a fresh one from the provider (cached by the plugin), so a budget gets its baseline at
     * the start. `fetch: false`: the stored reading only. Null: unknown.
     */
    async fiveHour(payerId: Id, provider: string, opts: { fetch?: boolean } = {}): Promise<FiveHourReading | null> {
      const pick = (l: ProviderLimits | null | undefined) => {
        const w = l?.windows.find((x) => x.id === 'five_hour' && typeof x.usedPercent === 'number');
        return w ? { usedPercent: w.usedPercent!, resetsAt: w.resetsAt } : null;
      };
      const stored = (await providers.latestLimits([payerId], provider).catch(() => null))?.get(payerId);
      const reading = pick(stored);
      if (reading && !stored?.stale) return reading;
      if (opts.fetch === false) return reading;
      const fresh = await providers.limits(payerId, provider).catch(() => null);
      return pick(fresh) ?? reading;
    },

    /** the providers of these agents (first-seen order; an unknown agent counts as Claude) */
    async providersOf(agentIds: Id[]): Promise<string[]> {
      const rows = await db<{ id: Id; provider: string | null }[]>`SELECT id, provider FROM agents WHERE id = ANY(${agentIds}::uuid[])`;
      const byId = new Map(rows.map((r) => [r.id, r.provider || DEFAULT_PROVIDER]));
      return [...new Set(agentIds.map((id) => byId.get(id) ?? DEFAULT_PROVIDER))];
    },
  };
}

export type WindowReader = ReturnType<typeof createWindowReader>;
