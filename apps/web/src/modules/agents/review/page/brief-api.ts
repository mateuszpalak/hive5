import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { markKeyChangeResponseSchema, reviewBriefResponseSchema, reviewQueueResponseSchema, reviewResponseSchema, type Id, type ReviewBrief } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { reviewKeys } from '../api';

const queueKey = (orgId: Id) => [...reviewKeys.all, 'queue', orgId] as const;
export const briefKey = (reviewId: Id, version: number) => [...reviewKeys.all, 'brief', reviewId, version] as const;

export function useReviewQueue() {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('agent.review.changed', () => void qc.invalidateQueries({ queryKey: queueKey(org.id) }));
  return useQuery({ queryKey: queueKey(org.id), staleTime: 30_000, queryFn: async () => (await api.get('/api/agents/reviews/queue', reviewQueueResponseSchema)).items });
}

export function useReview(reviewId: Id) {
  return useQuery({ queryKey: reviewKeys.detail(reviewId), retry: false, queryFn: async () => (await api.get(`/api/agents/reviews/${reviewId}`, reviewResponseSchema)).review });
}

export function useReviewBrief(reviewId: Id, version: number) {
  return useQuery({
    queryKey: briefKey(reviewId, version),
    retry: false,
    queryFn: async () => (await api.get(`/api/agents/reviews/${reviewId}/brief`, reviewBriefResponseSchema, { query: { version } })).brief,
  });
}

export function useMarkKeyChange(reviewId: Id, version: number) {
  const qc = useQueryClient();
  const key = briefKey(reviewId, version);
  const show = (id: string, checked: boolean) =>
    qc.setQueryData<ReviewBrief>(key, (brief) => (brief ? { ...brief, keyChanges: brief.keyChanges.map((k) => (k.id === id ? { ...k, checked } : k)) } : brief));
  return useMutation({
    mutationFn: (input: { keyChangeId: string; checked: boolean }) => api.put(`/api/agents/reviews/${reviewId}/marks`, input, markKeyChangeResponseSchema),
    onMutate: (input) => show(input.keyChangeId, input.checked),
    onError: (_err, input) => show(input.keyChangeId, !input.checked),
  });
}
