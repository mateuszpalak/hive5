import type { DashboardContribution, DashboardContributor, DashboardCounters, DashboardData, DashboardQuery } from '@hive/contracts';
import { stripMentionMarkup } from './text.ts';

export const EMPTY_COUNTERS: DashboardCounters = {
  errors: null,
  tasks: null,
  reviews: null,
  workflows: null,
  agents: null,
  automations: null,
  devices: null,
};

export const CONTRIBUTOR_TIMEOUT_MS = 5000;

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    t.unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Merge counter parts: the reviews counter is shared by two modules (PRs, tasks in review). */
export function mergeCounters(parts: Partial<DashboardCounters>[]): DashboardCounters {
  const out: DashboardCounters = { ...EMPTY_COUNTERS };
  for (const p of parts) {
    for (const [k, v] of Object.entries(p) as [keyof DashboardCounters, DashboardCounters[keyof DashboardCounters]][]) {
      if (v === null || v === undefined) continue;
      if (k === 'reviews' && out.reviews) {
        const r = v as NonNullable<DashboardCounters['reviews']>;
        out.reviews = { pullRequests: out.reviews.pullRequests + r.pullRequests, tasksInReview: out.reviews.tasksInReview + r.tasksInReview };
      } else (out as unknown as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

/**
 * Run every contributor (in parallel, each with a timeout) and merge what they return. A failing
 * contributor is reported in `unavailable`; the rest of the dashboard still renders.
 */
export async function aggregate(
  contributors: DashboardContributor[],
  query: DashboardQuery,
  onError: (id: string, err: unknown) => void,
): Promise<Pick<DashboardData, 'decisions' | 'counters' | 'activity' | 'unavailable'>> {
  const results = await Promise.all(
    contributors.map(async (c) => {
      try {
        return { id: c.id, part: await withTimeout(c.collect(query), CONTRIBUTOR_TIMEOUT_MS) };
      } catch (err) {
        onError(c.id, err);
        return { id: c.id, part: null as DashboardContribution | null };
      }
    }),
  );
  const parts = results.map((r) => r.part).filter((p): p is DashboardContribution => p !== null);
  // mention markup (`@[Ala](user:…)`) is chat-internal: the Dashboard card and the inbox show `@Ala`
  const decisions = parts.flatMap((p) => p.decisions ?? []).map((d) => (d.detail ? { ...d, detail: stripMentionMarkup(d.detail) } : d));
  const activity = parts.flatMap((p) => p.activity ?? []);
  const inProject = <T extends { projectId?: string | null | undefined }>(x: T) => !query.projectId || !x.projectId || x.projectId === query.projectId;
  return {
    decisions: dedupe(decisions.filter(inProject))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100),
    activity: dedupe(activity.filter(inProject))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 60),
    counters: mergeCounters(parts.map((p) => p.counters ?? {})),
    unavailable: results.filter((r) => r.part === null).map((r) => r.id),
  };
}

function dedupe<T extends { key: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.key) ? false : (seen.add(x.key), true)));
}
