import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  errorMessage,
  workStreamListSchema,
  workStreamOptionsSchema,
  workStreamResponseSchema,
  type Id,
  type WorkStreamDetail,
  type WorkStreamLimits,
  type WorkStreamPlanTask,
  type WorkStreamResponse,
} from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { toast } from '@/ui';
import { streamsMessages } from './messages';

const BASE = '/api/workflows/streams';
const keys = {
  all: ['workflows', 'streams'] as const,
  list: (orgId: Id, projectId: string | undefined) => ['workflows', 'streams', 'list', orgId, projectId ?? 'all'] as const,
  one: (id: Id) => ['workflows', 'streams', 'one', id] as const,
  options: (projectId: Id) => ['workflows', 'streams', 'options', projectId] as const,
};

export function useStreams(projectId: string | undefined) {
  const { org } = useSession();
  return useQuery({
    queryKey: keys.list(org.id, projectId),
    queryFn: () => (projectId === 'none' ? [] : api.get(BASE, workStreamListSchema, { query: projectId ? { projectId } : {} }).then((r) => r.streams)),
  });
}

export function useStream(id: Id) {
  return useQuery({ queryKey: keys.one(id), queryFn: () => api.get(`${BASE}/${id}`, workStreamResponseSchema).then((r) => r.stream) });
}

export function useStreamOptions(projectId: Id | null) {
  return useQuery({
    queryKey: keys.options(projectId ?? ''),
    queryFn: () => api.get(`${BASE}/options`, workStreamOptionsSchema, { query: { projectId: projectId ?? '' } }),
    enabled: projectId !== null,
  });
}

export function useStreamsRealtime(): void {
  const qc = useQueryClient();
  useWsEvent('workflow.stream.changed', () => void qc.invalidateQueries({ queryKey: keys.all }));
  useWsEvent('workflow.run.updated', ({ run }) => {
    if (run.status === 'blocked' || run.status === 'running') void qc.invalidateQueries({ queryKey: [...keys.all, 'one'] });
  });
}

export function useCreateStream() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { projectId: Id; title: string; goal: string; plannerAgentId: Id }) => api.post(BASE, body, workStreamResponseSchema),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.all }),
  });
}

export type StreamAction =
  | { path: 'approve'; body: WorkStreamLimits & { version: number; hash: string } }
  | { path: 'plan'; body: { baseHash: string; tasks: WorkStreamPlanTask[] } }
  | { path: 'replan'; body: { instruction: string } }
  | { path: 'limits'; body: WorkStreamLimits }
  | { path: 'keep-plan' | 'pause' | 'resume' | 'cancel' | `tasks/${string}/retry` | `tasks/${string}/done`; body?: undefined };

export function useStreamAction(id: Id) {
  const qc = useQueryClient();
  return useMutation({
    meta: { answersADecision: true },
    mutationFn: ({ path, body }: StreamAction): Promise<WorkStreamResponse> => api.post(`${BASE}/${id}/${path}`, body ?? {}, workStreamResponseSchema),
    onSuccess: (r) => qc.setQueryData(keys.one(id), r.stream),
    onError: (err) => {
      toast.error(streamsMessages.t('actionFailed'), { description: errorMessage(err) });
      void qc.invalidateQueries({ queryKey: keys.all });
    },
  });
}

export type StreamActions = ReturnType<typeof useStreamAction>;

export function planTasksOf(stream: Pick<WorkStreamDetail, 'tasks'>): WorkStreamPlanTask[] {
  return stream.tasks.map(({ key, title, description, acceptanceCriteria, dependsOn, agentId, repoId }) => ({ key, title, description, acceptanceCriteria, dependsOn, agentId, repoId }));
}
