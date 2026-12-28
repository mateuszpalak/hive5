import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { reviewDiffResponseSchema, reviewResponseSchema, reviewsByRunsResponseSchema, runReviewResponseSchema, type Id, type ResultReview } from '@hive/contracts';
import { api, useWsEvent } from '@/shell';

export const reviewKeys = {
  all: ['agents', 'review'] as const,
  ofRun: (runId: Id) => ['agents', 'review', 'run', runId] as const,
  detail: (reviewId: Id) => ['agents', 'review', 'detail', reviewId] as const,
  diff: (reviewId: Id, version: number, against: number | null) => ['agents', 'review', 'diff', reviewId, version, against] as const,
};

export function useRunReview(runId: Id, enabled = true) {
  return useQuery({
    queryKey: reviewKeys.ofRun(runId),
    enabled,
    queryFn: async () => (await api.get(`/api/agents/runs/${runId}/review`, runReviewResponseSchema)).review,
  });
}

export function useReviewDiff(reviewId: Id, version: number, against: number | null) {
  return useQuery({
    queryKey: reviewKeys.diff(reviewId, version, against),
    staleTime: Infinity,
    retry: false,
    queryFn: async () => (await api.get(`/api/agents/reviews/${reviewId}/diff`, reviewDiffResponseSchema, { query: { version, ...(against ? { against } : {}) } })).diff,
  });
}

const BATCH = 50;
let queued = new Map<Id, ((r: ResultReview | null) => void)[]>();
let timer: ReturnType<typeof setTimeout> | null = null;

async function flush(): Promise<void> {
  const batch = queued;
  queued = new Map();
  timer = null;
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const found = await api
      .get('/api/agents/reviews/by-runs', reviewsByRunsResponseSchema, { query: { ids: chunk.join(',') } })
      .then((r) => {
        const byId = new Map(r.reviews.map((rv) => [rv.id, rv]));
        return new Map(r.runs.map((x) => [x.runId, byId.get(x.reviewId) ?? null]));
      })
      .catch(() => new Map<Id, ResultReview | null>());
    for (const id of chunk) for (const resolve of batch.get(id) ?? []) resolve(found.get(id) ?? null);
  }
}

function loadRunReview(runId: Id): Promise<ResultReview | null> {
  return new Promise((resolve) => {
    const waiting = queued.get(runId);
    if (waiting) waiting.push(resolve);
    else queued.set(runId, [resolve]);
    timer ??= setTimeout(() => void flush(), 16);
  });
}

const batchedReviewQuery = (runId: Id) => ({ queryKey: reviewKeys.ofRun(runId), staleTime: 30_000, queryFn: () => loadRunReview(runId) });

export function useRunReviewBatched(runId: Id | null) {
  return useQuery({ ...batchedReviewQuery(runId ?? ''), enabled: Boolean(runId) });
}

export function useRunReviewsBatched(runIds: readonly Id[]) {
  return useQueries({ queries: runIds.map(batchedReviewQuery) });
}

function settle(qc: QueryClient, review: ResultReview): void {
  for (const v of review.versions) qc.setQueryData(reviewKeys.ofRun(v.runId), review);
  void qc.invalidateQueries({ queryKey: reviewKeys.all, predicate: (q) => q.queryKey[2] !== 'diff' });
}

export function useAcceptResult() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { reviewId: Id; version: number }) => (await api.post(`/api/agents/reviews/${input.reviewId}/accept`, { version: input.version }, reviewResponseSchema)).review,
    onSuccess: (review) => settle(qc, review),
  });
}

export function useMergeResult() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { reviewId: Id; version: number }) => (await api.post(`/api/agents/reviews/${input.reviewId}/merge`, { version: input.version }, reviewResponseSchema)).review,
    onSuccess: (review) => settle(qc, review),
  });
}

export function useReviewRealtime(): void {
  const qc = useQueryClient();
  useWsEvent('agent.review.changed', (p) => {
    void qc.invalidateQueries({
      queryKey: reviewKeys.all,
      predicate: (q) => (q.queryKey[2] === 'run' && p.runIds.includes(String(q.queryKey[3]))) || (q.queryKey[2] === 'detail' && q.queryKey[3] === p.reviewId),
    });
  });
}
