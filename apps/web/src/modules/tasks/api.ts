import { useMemo } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  taskAssignAgentResponseSchema,
  taskAssigneesResponseSchema,
  taskBoardResponseSchema,
  taskCommentResponseSchema,
  taskDetailResponseSchema,
  taskLinearStatusResponseSchema,
  taskLinearSyncResponseSchema,
  taskResponseSchema,
  taskRunWorkflowResponseSchema,
  taskWorkflowFallbackResponseSchema,
  taskWorkflowOptionsResponseSchema,
  type Id,
  type Task,
  type CreateTaskBody,
  type UpdateTaskBody,
  type UpdateTaskBoardBody,
} from '@hive/contracts';
import { api, ApiError, useModuleEnabled, useSession, useWsEvent } from '@/shell';
import { toast } from '@/ui';
import { inView, moveTaskLocally, upsertTask } from './logic';
import type { BoardResponse, BoardView, TaskDetailResponse, WorkflowOption } from './types';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export const tasksKeys = {
  all: ['tasks'] as const,
  boards: (projectId: Id) => ['tasks', 'board', projectId] as const,
  board: (projectId: Id, view: BoardView | null) => ['tasks', 'board', projectId, view ?? 'default'] as const,
  detail: (taskId: Id) => ['tasks', 'detail', taskId] as const,
  assignees: (orgId: Id) => ['tasks', 'assignees', orgId] as const,
  workflows: (orgId: Id, projectId: Id | null) => ['tasks', 'workflows', orgId, projectId] as const,
  linear: (orgId: Id) => ['tasks', 'linear', orgId] as const,
};

export type { CreateTaskBody, UpdateTaskBody };

export type BoardBody = Omit<UpdateTaskBoardBody, 'isDefault' | 'slug'>;

const errorToast = (title: string) => (err: unknown) => toast.error(title, { description: err instanceof Error ? err.message : String(err) });

const boardQuery = (projectId: Id | null, view: BoardView | null) => ({
  queryKey: tasksKeys.board(projectId ?? 'none', view),
  queryFn: () => api.get(`/api/tasks/projects/${projectId}/board`, taskBoardResponseSchema, view ? { query: { board: view } } : undefined),
  enabled: !!projectId,
});

export function useBoard(projectId: Id | null, view: BoardView | null) {
  return useQuery(boardQuery(projectId, view));
}

const boardStates = (results: UseQueryResult<BoardResponse>[]) => results.map(({ data, error, isLoading, isRefetching, refetch }) => ({ data, error, isLoading, isRefetching, refetch }));

export function useAllBoards<P extends { id: Id }>(projects: readonly P[]) {
  const queries = useQueries({ queries: projects.map((p) => boardQuery(p.id, 'all')), combine: boardStates });
  return useMemo(() => projects.flatMap((project, i) => (queries[i] ? [{ project, query: queries[i] }] : [])), [projects, queries]);
}

export function useTaskDetail(taskId: Id | null) {
  return useQuery({
    queryKey: tasksKeys.detail(taskId ?? 'none'),
    queryFn: () => api.get(`/api/tasks/${taskId}`, taskDetailResponseSchema),
    enabled: !!taskId,
  });
}

export function useAssignees() {
  const { org } = useSession();
  return useQuery({
    queryKey: tasksKeys.assignees(org.id),
    queryFn: () => api.get('/api/tasks/assignees', taskAssigneesResponseSchema),
    staleTime: 60_000,
  });
}

export function useWorkflowOptions(projectId: Id | null, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: tasksKeys.workflows(org.id, projectId),
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<{ available: boolean; workflows: WorkflowOption[] }> => {
      const q = projectId ? { projectId } : undefined;
      const res = await api.get('/api/tasks/workflows', taskWorkflowOptionsResponseSchema, q ? { query: q } : undefined);
      if (!res.available || res.listable !== false) return { available: res.available, workflows: res.workflows };
      try {
        const fallback = await api.get('/api/workflows', taskWorkflowFallbackResponseSchema, q ? { query: q } : undefined);
        return {
          available: true,
          workflows: fallback.workflows.map((w) => ({ id: w.id, name: w.name, description: w.description ?? '', projectId: w.projectId ?? null })),
        };
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'not_found' || err.code === 'service_unavailable')) return { available: false, workflows: [] };
        throw err;
      }
    },
  });
}

export const LINEAR_MODULE = 'integrations-linear';

export function useLinearStatus() {
  const { org } = useSession();
  const on = useModuleEnabled(LINEAR_MODULE);
  const query = useQuery({
    queryKey: tasksKeys.linear(org.id),
    queryFn: async () => (await api.get('/api/tasks/linear/status', taskLinearStatusResponseSchema)).status,
    staleTime: 60_000,
    enabled: on,
  });
  return on ? query : { ...query, data: undefined };
}

function patchBoard(qc: QueryClient, projectId: Id, fn: (tasks: Task[], view: BoardResponse) => Task[]): void {
  qc.setQueriesData<BoardResponse>({ queryKey: tasksKeys.boards(projectId) }, (prev) => (prev ? { ...prev, tasks: fn(prev.tasks, prev) } : prev));
}

function putTask(qc: QueryClient, task: Task): void {
  patchBoard(qc, task.projectId, (tasks, view) => (inView(view, task) ? upsertTask(tasks, task) : tasks.filter((t) => t.id !== task.id)));
  qc.setQueryData<TaskDetailResponse>(tasksKeys.detail(task.id), (prev) => (prev ? { ...prev, task } : prev));
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskBody) => api.post('/api/tasks', body, taskResponseSchema),
    onSuccess: ({ task }) => putTask(qc, task),
    onError: errorToast(tr('couldNotCreateTheTask')),
  });
}

export function useUpdateTask(task: Pick<Task, 'id' | 'projectId'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateTaskBody) => api.patch(`/api/tasks/${task.id}`, patch, taskResponseSchema),
    onMutate: async (patch) => {
      const prevDetail = qc.getQueryData<TaskDetailResponse>(tasksKeys.detail(task.id));
      const prevBoard = qc.getQueriesData<BoardResponse>({ queryKey: tasksKeys.boards(task.projectId) });
      const apply = (t: Task): Task => ({ ...t, ...patch });
      patchBoard(qc, task.projectId, (tasks) => tasks.map((t) => (t.id === task.id ? apply(t) : t)));
      qc.setQueryData<TaskDetailResponse>(tasksKeys.detail(task.id), (prev) => (prev ? { ...prev, task: apply(prev.task) } : prev));
      return { prevDetail, prevBoard };
    },
    onError: (err, _patch, snapshot) => {
      for (const [key, data] of snapshot?.prevBoard ?? []) qc.setQueryData(key, data);
      if (snapshot?.prevDetail) qc.setQueryData(tasksKeys.detail(task.id), snapshot.prevDetail);
      errorToast(tr('couldNotSaveTheChanges'))(err);
    },
    onSuccess: ({ task: fresh }, patch) => {
      putTask(qc, fresh);
      void qc.invalidateQueries({ queryKey: tasksKeys.detail(task.id) });
      if (patch.boardId) void qc.invalidateQueries({ queryKey: tasksKeys.boards(task.projectId) });
    },
  });
}

export function useMoveTask(projectId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { taskId: Id; status: string; index: number }) => api.post(`/api/tasks/${input.taskId}/move`, { status: input.status, index: input.index }, taskResponseSchema),
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: tasksKeys.boards(projectId) });
      const prev = qc.getQueriesData<BoardResponse>({ queryKey: tasksKeys.boards(projectId) });
      patchBoard(qc, projectId, (tasks) => moveTaskLocally(tasks, input.taskId, input.status, input.index));
      return { prev };
    },
    onError: (err, _input, snapshot) => {
      for (const [key, data] of snapshot?.prev ?? []) qc.setQueryData(key, data);
      errorToast(tr('couldNotMoveTheTask'))(err);
    },
    onSuccess: ({ task }) => putTask(qc, task),
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (task: Pick<Task, 'id' | 'projectId'>) => api.delete(`/api/tasks/${task.id}`),
    onSuccess: (_res, task) => {
      patchBoard(qc, task.projectId, (tasks) => tasks.filter((t) => t.id !== task.id));
      qc.removeQueries({ queryKey: tasksKeys.detail(task.id) });
    },
    onError: errorToast(tr('couldNotDeleteTheTask')),
  });
}

export function useCommentMutations(taskId: Id) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
  const add = useMutation({
    mutationFn: (body: string) => api.post(`/api/tasks/${taskId}/comments`, { body }, taskCommentResponseSchema),
    onSuccess: ({ comment }) => {
      qc.setQueryData<TaskDetailResponse>(tasksKeys.detail(taskId), (prev) => (prev && !prev.comments.some((c) => c.id === comment.id) ? { ...prev, comments: [...prev.comments, comment] } : prev));
    },
    onError: errorToast(tr('couldNotAddTheComment')),
  });
  const edit = useMutation({
    mutationFn: (input: { id: Id; body: string }) => api.patch(`/api/tasks/${taskId}/comments/${input.id}`, { body: input.body }),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotSaveTheComment')),
  });
  const remove = useMutation({
    mutationFn: (id: Id) => api.delete(`/api/tasks/${taskId}/comments/${id}`),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotDeleteTheComment')),
  });
  return { add, edit, remove };
}

export function useSetColumns(projectId: Id, boardId: Id | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { columns: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[]; moveTo?: string }) =>
      api.put(`/api/tasks/projects/${projectId}/columns`, boardId ? { ...input, boardId } : input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tasksKeys.boards(projectId) }),
    onError: errorToast(tr('couldNotSaveTheColumns')),
  });
}

export function useBoardMutations(projectId: Id) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: tasksKeys.boards(projectId) });
  const base = `/api/tasks/projects/${projectId}/boards`;
  const create = useMutation({
    mutationFn: (body: BoardBody & { name: string; copyColumnsFrom?: Id | null }) => api.post(base, body),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotCreateTheBoard')),
  });
  const update = useMutation({
    mutationFn: (input: { boardId: Id; patch: BoardBody & { isDefault?: true } }) => api.patch(`${base}/${input.boardId}`, input.patch),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotSaveTheBoard')),
  });
  const reorder = useMutation({
    mutationFn: (boardIds: Id[]) => api.put(`${base}/order`, { boardIds }),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotReorderTheBoards')),
  });
  const remove = useMutation({
    mutationFn: (input: { boardId: Id; moveTo?: Id }) => api.delete(`${base}/${input.boardId}`, input.moveTo ? { query: { moveTo: input.moveTo } } : undefined),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotDeleteTheBoard')),
  });
  return { create, update, reorder, remove };
}

export function useAssignAgent(task: Pick<Task, 'id' | 'projectId'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { agentId: Id; instruction?: string; run: boolean; runnerTarget?: string; repoId?: Id; waitForMe?: boolean }) =>
      api.post(`/api/tasks/${task.id}/assign-agent`, input, taskAssignAgentResponseSchema),
    onSuccess: ({ task: fresh, runId }) => {
      putTask(qc, fresh);
      void qc.invalidateQueries({ queryKey: tasksKeys.detail(task.id) });
      toast.success(runId ? tr('agentWorkingOnTask') : tr('agentAssigned'));
    },
    onError: errorToast(tr('couldNotAssignTheAgent')),
  });
}

export function useRunWorkflow(task: Pick<Task, 'id' | 'projectId'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (workflowId: Id) => api.post(`/api/tasks/${task.id}/run-workflow`, { workflowId }, taskRunWorkflowResponseSchema),
    onSuccess: ({ task: fresh }) => {
      putTask(qc, fresh);
      void qc.invalidateQueries({ queryKey: tasksKeys.detail(task.id) });
      toast.success(tr('workflowStarted'));
    },
    onError: errorToast(tr('couldNotStartTheWorkflow')),
  });
}

export function useLinearSync() {
  const qc = useQueryClient();
  const { org } = useSession();
  return useMutation({
    mutationFn: () => api.post('/api/tasks/linear/sync', {}, taskLinearSyncResponseSchema),
    onSuccess: ({ result, status }) => {
      qc.setQueryData(tasksKeys.linear(org.id), status);
      void qc.invalidateQueries({ queryKey: ['tasks', 'board'] });
      if (result.error) toast.error(tr('syncWithLinearFailed'), { description: result.error });
      else toast.success(tr('syncedWithLinear'), { description: tr('newUpdated', { created: result.created, updated: result.updated }) });
    },
    onError: errorToast(tr('syncWithLinearFailed')),
  });
}

export function useTasksRealtime(projectId: Id | null, taskId: Id | null) {
  const qc = useQueryClient();
  const { org } = useSession();
  const forProject = (pid: Id) => projectId === null || pid === projectId;

  useWsEvent('task.created', ({ task }) => {
    if (forProject(task.projectId)) patchBoard(qc, task.projectId, (tasks, view) => (inView(view, task) ? upsertTask(tasks, task) : tasks));
  });
  useWsEvent('task.updated', ({ task }) => {
    if (qc.isMutating() === 0) putTask(qc, task);
    else void qc.invalidateQueries({ queryKey: tasksKeys.boards(task.projectId) });
    if (task.id === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(task.id) });
  });
  useWsEvent('task.deleted', ({ taskId: id, projectId: pid }) => {
    patchBoard(qc, pid, (tasks) => tasks.filter((t) => t.id !== id));
    if (id === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(id) });
  });
  useWsEvent('task.columns.updated', ({ projectId: pid }) => void qc.invalidateQueries({ queryKey: tasksKeys.boards(pid) }));
  useWsEvent('task.boards.updated', ({ projectId: pid }) => {
    void qc.invalidateQueries({ queryKey: tasksKeys.boards(pid) });
    if (taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
  });
  useWsEvent('task.comment.created', ({ taskId: id }) => {
    if (id === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(id) });
  });
  useWsEvent('task.comment.updated', ({ taskId: id }) => {
    if (id === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(id) });
  });
  useWsEvent('task.comment.deleted', ({ taskId: id }) => {
    if (id === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(id) });
  });
  useWsEvent('task.activity.created', ({ taskId: id }) => {
    if (id === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(id) });
  });
  useWsEvent('workflow.run.updated', ({ run }) => {
    if (taskId && run.taskId === taskId) void qc.invalidateQueries({ queryKey: tasksKeys.detail(taskId) });
  });
  useWsEvent('task.linear.synced', ({ orgId }) => {
    if (orgId !== org.id) return;
    void qc.invalidateQueries({ queryKey: tasksKeys.linear(orgId) });
    void qc.invalidateQueries({ queryKey: ['tasks', 'board'] });
  });
  useWsEvent('agent.status.changed', () => void qc.invalidateQueries({ queryKey: tasksKeys.assignees(org.id) }));
}
