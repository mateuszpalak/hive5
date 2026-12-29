import { useCallback, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { projectTaskStagesResponseSchema, taskProgressResponseSchema, type Id, type ProjectTaskStagesResponse } from '@hive/contracts';
import { api, useWsEvent } from '@/shell';
import { wfKeys } from '../api';

const STALE_MS = 30_000;
const RECHECK_MS = 60_000;
const GATHER_EVENTS_MS = 2_000;

function useBoardStages<T>(projectId: Id, select: (board: ProjectTaskStagesResponse) => T) {
  return useQuery({
    queryKey: wfKeys.taskStages(projectId),
    queryFn: () => api.get(`/api/workflows/projects/${projectId}/task-stages`, projectTaskStagesResponseSchema),
    select,
    staleTime: STALE_MS,
  });
}

export function useTaskStage(projectId: Id, taskId: Id) {
  return useBoardStages(projectId, (board) => board.stages[taskId] ?? null);
}

export function useAllTaskStages(projectId: Id, taskId: Id) {
  return useBoardStages(projectId, (board) => board.allStages?.[taskId] ?? null);
}

export function useTaskProgress(taskId: Id) {
  return useQuery({
    queryKey: wfKeys.taskProgress(taskId),
    queryFn: () => api.get(`/api/workflows/tasks/${taskId}/progress`, taskProgressResponseSchema).then((r) => r.progress),
    staleTime: STALE_MS,
  });
}

export function useTaskStagesRealtime(): void {
  const qc = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(() => {
    timer.current = null;
    void qc.invalidateQueries({ queryKey: ['workflows', 'task-stages'] });
    void qc.invalidateQueries({ queryKey: ['workflows', 'task-progress'] });
  }, [qc]);
  useEffect(() => {
    const recheck = setInterval(refresh, RECHECK_MS);
    return () => {
      clearInterval(recheck);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [refresh]);
  const refreshSoon = () => {
    timer.current ??= setTimeout(refresh, GATHER_EVENTS_MS);
  };
  useWsEvent('workflow.run.updated', ({ run }) => {
    if (run.taskId) refreshSoon();
  });
  useWsEvent('workflow.approval.requested', refreshSoon);
  useWsEvent('workflow.approval.decided', refreshSoon);
  useWsEvent('workflow.pull_request.changed', refreshSoon);
  useWsEvent('agent.approval.requested', refreshSoon);
  useWsEvent('agent.approval.decided', refreshSoon);
}
