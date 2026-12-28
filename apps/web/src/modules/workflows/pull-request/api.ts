import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { mergePullRequestResponseSchema, runPullRequestsResponseSchema, type Id, type MergePullRequestBody, type RunPullRequest } from '@hive/contracts';
import { api, useWsEvent } from '@/shell';
import { wfKeys } from '../api';

const STALE_MS = 30_000;
const RECHECK_MS = 5_000;
const STILL_CHECKING = 'mergeStillChecking';

const pullRequestsKey = ['workflows', 'pull-requests'] as const;

export type PullRequestSource = { runId: Id } | { taskId: Id };

const pathOf = (source: PullRequestSource) => ('runId' in source ? `/api/workflows/runs/${source.runId}/pull-requests` : `/api/workflows/tasks/${source.taskId}/pull-requests`);

export function usePullRequests(source: PullRequestSource) {
  const qc = useQueryClient();
  const queryKey = [...pullRequestsKey, source] as const;
  const refresh = () => void qc.invalidateQueries({ queryKey });
  useWsEvent('workflow.pull_request.changed', refresh);
  useWsEvent('workflow.approval.decided', refresh);
  useWsEvent('workflow.step.updated', ({ step }) => {
    if (step.status === 'succeeded' || step.status === 'blocked') refresh();
  });
  return useQuery({
    queryKey,
    queryFn: () => api.get(pathOf(source), runPullRequestsResponseSchema).then((r) => r.pullRequests),
    staleTime: STALE_MS,
    refetchInterval: (q) => (q.state.data?.some((pr) => pr.block?.key === STILL_CHECKING) ? RECHECK_MS : false),
  });
}

export function useMergePullRequest(pr: Pick<RunPullRequest, 'id' | 'runId'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MergePullRequestBody) => api.post(`/api/workflows/runs/${pr.runId}/pull-requests/${pr.id}/merge`, body, mergePullRequestResponseSchema),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: pullRequestsKey }), qc.invalidateQueries({ queryKey: wfKeys.run(pr.runId) })]),
  });
}
