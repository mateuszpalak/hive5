import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { devicePreviewsResponseSchema, errorMessage, previewVisitResponseSchema, runPreviewResponseSchema, runPreviewsResponseSchema, type Id } from '@hive/contracts';
import { api, platform, useSession, useWsEvent } from '@/shell';
import { toast } from '@/ui';
import { previewMessages } from './previews.messages';

const OPEN_POLL_MS = 30_000;
const RUN_POLL_MS = 5000;
const TASK_POLL_MS = 15_000;
const ALL = ['runners', 'previews'] as const;

export function useMyOpenPreviews() {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('runner.preview.changed', () => void qc.invalidateQueries({ queryKey: ALL }));
  return useQuery({
    queryKey: [...ALL, 'mine', org.id],
    queryFn: async () => (await api.get('/api/runners/previews', devicePreviewsResponseSchema)).previews,
    refetchInterval: (q) => (q.state.data?.length ? OPEN_POLL_MS : false),
  });
}

export function useRunPreview(runId: Id) {
  return useQuery({
    queryKey: [...ALL, 'run', runId],
    queryFn: async () => (await api.get(`/api/runners/runs/${runId}/preview`, runPreviewResponseSchema)).preview,
    refetchInterval: RUN_POLL_MS,
  });
}

export function useTaskPreviews(taskId: Id) {
  return useQuery({
    queryKey: [...ALL, 'task', taskId],
    queryFn: async () => (await api.get(`/api/runners/tasks/${taskId}/previews`, runPreviewsResponseSchema)).previews,
    refetchInterval: TASK_POLL_MS,
  });
}

export function useSwitchPreview() {
  const qc = useQueryClient();
  const { t } = previewMessages.useT();
  return useMutation({
    mutationFn: ({ runId, open }: { runId: Id; open: boolean }) => {
      const url = `/api/runners/runs/${runId}/preview`;
      return open ? api.post(url, {}, runPreviewResponseSchema) : api.delete(url, runPreviewResponseSchema);
    },
    onSuccess: (_answer, { open }) => toast.success(open ? t('opened') : t('closed')),
    onError: (err, { open }) => toast.error(open ? t('openFailed') : t('closeFailed'), { description: errorMessage(err) }),
    onSettled: () => qc.invalidateQueries({ queryKey: ALL }),
  });
}

export function useVisitPreview() {
  const { t } = previewMessages.useT();
  return useMutation({
    mutationFn: async (runId: Id) => platform.openExternal((await api.post(`/api/runners/runs/${runId}/preview/visit`, {}, previewVisitResponseSchema)).url),
    onError: (err) => toast.error(t('visitFailed'), { description: errorMessage(err) }),
  });
}
