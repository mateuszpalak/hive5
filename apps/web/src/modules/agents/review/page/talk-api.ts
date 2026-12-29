import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isRunTerminal, reviewAskedResponseSchema, reviewRuleResponseSchema, reviewTalkResponseSchema, type DecideReviewRule, type DiffLineRange, type Id, type ReviewTalk } from '@hive/contracts';
import { api } from '@/shell';
import { reviewKeys } from '../api';
import { briefKey } from './brief-api';

const ANSWER_CHECK_MS = 3000;

const talkKey = (reviewId: Id, version: number) => [...reviewKeys.all, 'talk', reviewId, version] as const;
const openCount = (talk: ReviewTalk | undefined): number =>
  talk ? [...talk.questions, ...talk.opinions, ...(talk.flowAsked ? [talk.flowAsked] : [])].filter((x) => !isRunTerminal(x.status)).length : 0;

export function useReviewTalk(reviewId: Id, version: number) {
  const qc = useQueryClient();
  const talk = useQuery({
    queryKey: talkKey(reviewId, version),
    retry: false,
    refetchInterval: (query) => (openCount(query.state.data) > 0 ? ANSWER_CHECK_MS : false),
    queryFn: () => api.get(`/api/agents/reviews/${reviewId}/talk`, reviewTalkResponseSchema, { query: { version } }),
  });
  const finished = talk.data?.opinions.filter((o) => isRunTerminal(o.status)).length;
  const known = useRef(finished);
  useEffect(() => {
    if (known.current !== undefined && finished !== known.current) void qc.invalidateQueries({ queryKey: briefKey(reviewId, version) });
    known.current = finished;
  }, [finished, qc, reviewId, version]);
  return talk;
}

function useAsk<T extends object>(reviewId: Id, version: number, what: 'questions' | 'opinions' | 'flow') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: T & { requestId: string }) => api.post(`/api/agents/reviews/${reviewId}/${what}`, { ...input, version }, reviewAskedResponseSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: talkKey(reviewId, version) }),
  });
}

export const useAskQuestion = (reviewId: Id, version: number) => useAsk<DiffLineRange & { body: string }>(reviewId, version, 'questions');
export const useAskFlow = (reviewId: Id, version: number) => useAsk<object>(reviewId, version, 'flow');
export const useAskOpinion = (reviewId: Id, version: number) => useAsk<{ agentId: Id }>(reviewId, version, 'opinions');

export function useDecideRule(reviewId: Id, version: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: DecideReviewRule) => api.post(`/api/agents/reviews/${reviewId}/rule`, input, reviewRuleResponseSchema),
    onSuccess: () => qc.invalidateQueries({ queryKey: briefKey(reviewId, version) }),
  });
}
