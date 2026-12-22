import type { DashboardContributor, DashboardCounters, DashboardData, DashboardDecision, DashboardQuery } from '@hive/contracts';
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

export function mergeCounters(parts: Partial<DashboardCounters>[]): DashboardCounters {
  const out: DashboardCounters = { ...EMPTY_COUNTERS };
  for (const { reviews, ...rest } of parts) {
    for (const [k, v] of Object.entries(rest)) if (v !== null && v !== undefined) Object.assign(out, { [k]: v });
    if (reviews) out.reviews = out.reviews ? { pullRequests: out.reviews.pullRequests + reviews.pullRequests, tasksInReview: out.reviews.tasksInReview + reviews.tasksInReview } : reviews;
  }
  return out;
}

type ReportFailure = (id: string, err: unknown) => void;

async function readEach<T>(reads: { id: string; read: () => Promise<T> }[], onError: ReportFailure): Promise<{ parts: T[]; unavailable: string[] }> {
  const results = await Promise.allSettled(reads.map(async ({ read }) => withTimeout(read(), CONTRIBUTOR_TIMEOUT_MS)));
  const parts: T[] = [];
  const unavailable: string[] = [];
  for (const [i, { id }] of reads.entries()) {
    const result = results[i]!;
    if (result.status === 'fulfilled') {
      parts.push(result.value);
      continue;
    }
    onError(id, result.reason);
    unavailable.push(id);
  }
  return { parts, unavailable };
}

const inProjectOf =
  (query: DashboardQuery) =>
  (x: { projectId?: string | null | undefined }): boolean =>
    !query.projectId || !x.projectId || x.projectId === query.projectId;

function mergeDecisions(lists: DashboardDecision[][], query: DashboardQuery): DashboardDecision[] {
  const plain = lists.flat().map((d) => (d.detail ? { ...d, detail: stripMentionMarkup(d.detail) } : d));
  return dedupe(plain.filter(inProjectOf(query)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
}

export async function aggregate(
  contributors: DashboardContributor[],
  query: DashboardQuery,
  onError: ReportFailure,
): Promise<Pick<DashboardData, 'decisions' | 'counters' | 'activity' | 'unavailable'>> {
  const { parts, unavailable } = await readEach(
    contributors.map((c) => ({
      id: c.id,
      read: async () => {
        const [decisions, overview] = await Promise.all([c.decisions?.(query), c.overview?.(query)]);
        return { decisions: decisions ?? [], activity: overview?.activity ?? [], counters: overview?.counters ?? {} };
      },
    })),
    onError,
  );
  return {
    decisions: mergeDecisions(
      parts.map((p) => p.decisions),
      query,
    ),
    activity: dedupe(parts.flatMap((p) => p.activity).filter(inProjectOf(query)))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 60),
    counters: mergeCounters(parts.map((p) => p.counters)),
    unavailable,
  };
}

export async function aggregateDecisions(contributors: DashboardContributor[], query: DashboardQuery, onError: ReportFailure): Promise<DashboardDecision[]> {
  const reads = contributors.flatMap((c) => {
    const { id, decisions } = c;
    return decisions ? [{ id, read: () => decisions.call(c, query) }] : [];
  });
  const { parts, unavailable } = await readEach(reads, onError);
  if (reads.length > 0 && unavailable.length === reads.length) throw new Error(`dashboard contributors unavailable: ${unavailable.join(', ')}`);
  return mergeDecisions(parts, query);
}

function dedupe<T extends { key: string }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => (seen.has(x.key) ? false : (seen.add(x.key), true)));
}
