import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  diffCommentResponseSchema,
  diffCommentsResponseSchema,
  markCommentsSentResponseSchema,
  reviseResponseSchema,
  runWorktreeResponseSchema,
  sendCommentsResponseSchema,
  type DiffComment,
  type DiffLineRange,
  type Id,
} from '@hive/contracts';
import { api } from '@/shell';
import { agentKeys } from '../api';
import { reviewKeys } from './api';

/** PLQ-431 line comments and the live worktree — keys under ['agents', 'review', …]. */
export const commentKeys = {
  ofReview: (reviewId: Id) => ['agents', 'review', 'comments', 'review', reviewId] as const,
  ofRun: (runId: Id) => ['agents', 'review', 'comments', 'run', runId] as const,
  worktree: (runId: Id) => ['agents', 'review', 'worktree', runId] as const,
};

/** where comments are written: a result version, or the live changes of a run's worktree */
export type CommentScope = { kind: 'review'; reviewId: Id } | { kind: 'run'; runId: Id };

const keyOf = (scope: CommentScope) => (scope.kind === 'review' ? commentKeys.ofReview(scope.reviewId) : commentKeys.ofRun(scope.runId));
const urlOf = (scope: CommentScope) => (scope.kind === 'review' ? `/api/agents/reviews/${scope.reviewId}/comments` : `/api/agents/runs/${scope.runId}/comments`);

export function useDiffComments(scope: CommentScope | null) {
  return useQuery({
    queryKey: scope ? keyOf(scope) : ['agents', 'review', 'comments', 'none'],
    enabled: scope !== null,
    queryFn: async () => (await api.get(urlOf(scope!), diffCommentsResponseSchema)).comments,
  });
}

/** live changes: refreshed every few seconds while the agent works */
export function useRunWorktree(runId: Id, opts: { live: boolean; enabled?: boolean }) {
  return useQuery({
    queryKey: commentKeys.worktree(runId),
    enabled: opts.enabled ?? true,
    refetchInterval: opts.live ? 5000 : false,
    queryFn: async () => (await api.get(`/api/agents/runs/${runId}/worktree`, runWorktreeResponseSchema)).worktree,
  });
}

function upsert(qc: QueryClient, scope: CommentScope, comment: DiffComment): void {
  qc.setQueryData<DiffComment[]>(keyOf(scope), (list) => (list ? (list.some((c) => c.id === comment.id) ? list.map((c) => (c.id === comment.id ? comment : c)) : [...list, comment]) : [comment]));
}

export function useCreateComment(scope: CommentScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: DiffLineRange & { body: string; version?: number }) => (await api.post(urlOf(scope), input, diffCommentResponseSchema)).comment,
    onSuccess: (comment) => upsert(qc, scope, comment),
  });
}

export function useUpdateComment(scope: CommentScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { id: Id; body: string }) => (await api.patch(`/api/agents/diff-comments/${input.id}`, { body: input.body }, diffCommentResponseSchema)).comment,
    onSuccess: (comment) => upsert(qc, scope, comment),
  });
}

export function useDeleteComment(scope: CommentScope) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: Id) => {
      await api.delete(`/api/agents/diff-comments/${id}`);
      return id;
    },
    onSuccess: (id) => qc.setQueryData<DiffComment[]>(keyOf(scope), (list) => list?.filter((c) => c.id !== id)),
  });
}

function refreshAfterSend(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: reviewKeys.all, predicate: (q) => q.queryKey[2] !== 'diff' });
  void qc.invalidateQueries({ queryKey: agentKeys.all, predicate: (q) => q.queryKey[1] === 'runs' || q.queryKey[1] === 'detail' });
}

/** The review's composer: "Revise" with the text and the comment tokens (the next turn). */
export function useSendReviewComments(reviewId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { version: number; feedback: string; commentIds: Id[]; requestId: string }) => api.post(`/api/agents/reviews/${reviewId}/revise`, input, reviseResponseSchema),
    onSuccess: ({ review, runId }) => {
      for (const v of review.versions) qc.setQueryData(reviewKeys.ofRun(v.runId), review);
      qc.setQueryData(reviewKeys.ofRun(runId), review);
      refreshAfterSend(qc);
    },
  });
}

/** The worktree panel's composer: a steer while the run works, else its next turn. */
export function useSendRunComments(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { commentIds: Id[]; text: string; requestId: string }) => api.post(`/api/agents/runs/${runId}/comments/send`, input, sendCommentsResponseSchema),
    onSuccess: () => refreshAfterSend(qc),
  });
}

/** The chat composer sent the tokens: record the comments as sent. */
export async function markSentInChat(commentIds: Id[], chatMessageId: Id): Promise<void> {
  await api.post('/api/agents/diff-comments/sent', { commentIds, chatMessageId }, markCommentsSentResponseSchema);
}
