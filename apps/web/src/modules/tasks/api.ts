import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Actor, Id, Task, TaskLink, TaskPriority } from '@hive/contracts';
import { api, ApiError, useSession, useWsEvent } from '@/shell';
import { toast } from '@/ui';
import { inView, moveTaskLocally, upsertTask } from './logic';
import type { AssigneesResponse, BoardResponse, BoardView, LinearStatus, TaskBoard, TaskColumn, TaskComment, TaskDetailResponse, WorkflowOption } from './types';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export const tasksKeys = {
  all: ['tasks'] as const,
  /** every cached view (board / all boards) of a project */
  boards: (projectId: Id) => ['tasks', 'board', projectId] as const,
  /** view null = the project's default board (also what an older server returns) */
  board: (projectId: Id, view: BoardView | null) => ['tasks', 'board', projectId, view ?? 'default'] as const,
  detail: (taskId: Id) => ['tasks', 'detail', taskId] as const,
  assignees: (orgId: Id) => ['tasks', 'assignees', orgId] as const,
  workflows: (orgId: Id, projectId: Id | null) => ['tasks', 'workflows', orgId, projectId] as const,
  linear: (orgId: Id) => ['tasks', 'linear', orgId] as const,
};

export interface CreateTaskBody {
  projectId: Id;
  boardId?: Id;
  repoId?: Id | null;
  title: string;
  description?: string;
  status?: string;
  priority?: TaskPriority;
  assignee?: Actor | null;
  labels?: string[];
  links?: TaskLink[];
  dueAt?: string | null;
  startWorkflowId?: Id;
}

export type UpdateTaskBody = Partial<Pick<Task, 'title' | 'description' | 'status' | 'priority' | 'assignee' | 'labels' | 'links' | 'dueAt' | 'boardId' | 'repoId'>>;

export interface BoardBody {
  name?: string;
  description?: string;
  team?: string | null;
  /** PLQ-453 (D36): the board's default repositories */
  defaultRepoIds?: Id[];
  /** PLQ-456 (D36): Linear team key (ENG) or id whose issues land on the board; null unlinks */
  linearTeam?: string | null;
}

const errorToast = (title: string) => (err: unknown) => toast.error(title, { description: err instanceof Error ? err.message : String(err) });

// ---- queries ---------------------------------------------------------------------------------

export function useBoard(projectId: Id | null, view: BoardView | null) {
  return useQuery({
    queryKey: tasksKeys.board(projectId ?? 'none', view),
    queryFn: () => api.get<BoardResponse>(`/api/tasks/projects/${projectId}/board`, view ? { query: { board: view } } : undefined),
    enabled: !!projectId,
  });
}

export function useTaskDetail(taskId: Id | null) {
  return useQuery({
    queryKey: tasksKeys.detail(taskId ?? 'none'),
    queryFn: () => api.get<TaskDetailResponse>(`/api/tasks/${taskId}`),
    enabled: !!taskId,
  });
}

export function useAssignees() {
  const { org } = useSession();
  return useQuery({
    queryKey: tasksKeys.assignees(org.id),
    queryFn: () => api.get<AssigneesResponse>('/api/tasks/assignees'),
    staleTime: 60_000,
  });
}

/** Workflows for the picker: tasks endpoint, falling back to the workflows module REST list. */
export function useWorkflowOptions(projectId: Id | null, enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: tasksKeys.workflows(org.id, projectId),
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<{ available: boolean; workflows: WorkflowOption[] }> => {
      const q = projectId ? { projectId } : undefined;
      const res = await api.get<{ available: boolean; listable?: boolean; workflows: WorkflowOption[] }>('/api/tasks/workflows', q ? { query: q } : undefined);
      if (!res.available || res.listable !== false) return { available: res.available, workflows: res.workflows };
      try {
        const fallback = await api.get<{ workflows: { id: Id; name: string; description?: string; projectId?: Id | null }[] }>('/api/workflows', q ? { query: q } : undefined);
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

export function useLinearStatus() {
  const { org } = useSession();
  return useQuery({
    queryKey: tasksKeys.linear(org.id),
    queryFn: async () => (await api.get<{ status: LinearStatus }>('/api/tasks/linear/status')).status,
    staleTime: 60_000,
  });
}

// ---- cache helpers ---------------------------------------------------------------------------

/** apply `fn` to every cached view of the project (one board, all boards) */
function patchBoard(qc: QueryClient, projectId: Id, fn: (tasks: Task[], view: BoardResponse) => Task[]): void {
  qc.setQueriesData<BoardResponse>({ queryKey: tasksKeys.boards(projectId) }, (prev) => (prev ? { ...prev, tasks: fn(prev.tasks, prev) } : prev));
}

/** a task joins the views that show its board and leaves the others (it moved to another board) */
function putTask(qc: QueryClient, task: Task): void {
  patchBoard(qc, task.projectId, (tasks, view) => (inView(view, task) ? upsertTask(tasks, task) : tasks.filter((t) => t.id !== task.id)));
  qc.setQueryData<TaskDetailResponse>(tasksKeys.detail(task.id), (prev) => (prev ? { ...prev, task } : prev));
}

// ---- mutations -------------------------------------------------------------------------------

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskBody) => api.post<{ task: Task }>('/api/tasks', body),
    onSuccess: ({ task }) => putTask(qc, task),
    onError: errorToast(tr('couldNotCreateTheTask')),
  });
}

export function useUpdateTask(task: Pick<Task, 'id' | 'projectId'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateTaskBody) => api.patch<{ task: Task }>(`/api/tasks/${task.id}`, patch),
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
      // moved to another board: the lanes of the views it left / joined need a refetch for positions
      if (patch.boardId) void qc.invalidateQueries({ queryKey: tasksKeys.boards(task.projectId) });
    },
  });
}

export function useMoveTask(projectId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { taskId: Id; status: string; index: number }) => api.post<{ task: Task }>(`/api/tasks/${input.taskId}/move`, { status: input.status, index: input.index }),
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
    mutationFn: (task: Pick<Task, 'id' | 'projectId'>) => api.delete<void>(`/api/tasks/${task.id}`),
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
    mutationFn: (body: string) => api.post<{ comment: TaskComment }>(`/api/tasks/${taskId}/comments`, { body }),
    onSuccess: ({ comment }) => {
      qc.setQueryData<TaskDetailResponse>(tasksKeys.detail(taskId), (prev) => (prev && !prev.comments.some((c) => c.id === comment.id) ? { ...prev, comments: [...prev.comments, comment] } : prev));
    },
    onError: errorToast(tr('couldNotAddTheComment')),
  });
  const edit = useMutation({
    mutationFn: (input: { id: Id; body: string }) => api.patch<{ comment: TaskComment }>(`/api/tasks/${taskId}/comments/${input.id}`, { body: input.body }),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotSaveTheComment')),
  });
  const remove = useMutation({
    mutationFn: (id: Id) => api.delete<void>(`/api/tasks/${taskId}/comments/${id}`),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotDeleteTheComment')),
  });
  return { add, edit, remove };
}

export function useSetColumns(projectId: Id, boardId: Id | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { columns: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[]; moveTo?: string }) =>
      api.put<{ columns: TaskColumn[] }>(`/api/tasks/projects/${projectId}/columns`, boardId ? { ...input, boardId } : input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: tasksKeys.boards(projectId) }),
    onError: errorToast(tr('couldNotSaveTheColumns')),
  });
}

// ---- boards (D36) ----------------------------------------------------------------------------

export function useBoardMutations(projectId: Id) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: tasksKeys.boards(projectId) });
  const base = `/api/tasks/projects/${projectId}/boards`;
  const create = useMutation({
    mutationFn: (body: BoardBody & { name: string; copyColumnsFrom?: Id | null }) => api.post<{ board: TaskBoard; boards: TaskBoard[] }>(base, body),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotCreateTheBoard')),
  });
  const update = useMutation({
    mutationFn: (input: { boardId: Id; patch: BoardBody & { isDefault?: true } }) => api.patch<{ board: TaskBoard; boards: TaskBoard[] }>(`${base}/${input.boardId}`, input.patch),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotSaveTheBoard')),
  });
  const reorder = useMutation({
    mutationFn: (boardIds: Id[]) => api.put<{ boards: TaskBoard[] }>(`${base}/order`, { boardIds }),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotReorderTheBoards')),
  });
  const remove = useMutation({
    mutationFn: (input: { boardId: Id; moveTo?: Id }) =>
      api.delete<{ moved: number; to: TaskBoard; boards: TaskBoard[] }>(`${base}/${input.boardId}`, input.moveTo ? { query: { moveTo: input.moveTo } } : undefined),
    onSuccess: refresh,
    onError: errorToast(tr('couldNotDeleteTheBoard')),
  });
  return { create, update, reorder, remove };
}

export function useAssignAgent(task: Pick<Task, 'id' | 'projectId'>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { agentId: Id; instruction?: string; run: boolean; runnerTarget?: string; repoId?: Id; waitForMe?: boolean }) =>
      api.post<{ task: Task; runId: Id | null }>(`/api/tasks/${task.id}/assign-agent`, input),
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
    mutationFn: (workflowId: Id) => api.post<{ task: Task; runId: Id }>(`/api/tasks/${task.id}/run-workflow`, { workflowId }),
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
    mutationFn: () => api.post<{ result: { created: number; updated: number; skipped: number; error: string | null }; status: LinearStatus }>('/api/tasks/linear/sync'),
    onSuccess: ({ result, status }) => {
      qc.setQueryData(tasksKeys.linear(org.id), status);
      void qc.invalidateQueries({ queryKey: ['tasks', 'board'] });
      if (result.error) toast.error(tr('syncWithLinearFailed'), { description: result.error });
      else toast.success(tr('syncedWithLinear'), { description: tr('newUpdated', { created: result.created, updated: result.updated }) });
    },
    onError: errorToast(tr('syncWithLinearFailed')),
  });
}

// ---- realtime --------------------------------------------------------------------------------

/** Keep board + open task in sync with WS events (other users, agents, Linear). */
export function useTasksRealtime(projectId: Id | null, taskId: Id | null) {
  const qc = useQueryClient();
  const { org } = useSession();
  const forProject = (pid: Id) => projectId !== null && pid === projectId;

  useWsEvent('task.created', ({ task }) => {
    if (forProject(task.projectId)) patchBoard(qc, task.projectId, (tasks, view) => (inView(view, task) ? upsertTask(tasks, task) : tasks));
  });
  useWsEvent('task.updated', ({ task }) => {
    // server state is authoritative; while our own mutations are in flight, refetch instead of
    // overwriting optimistic data with a possibly older snapshot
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
  useWsEvent('task.linear.synced', ({ orgId }) => {
    if (orgId === org.id) void qc.invalidateQueries({ queryKey: tasksKeys.linear(orgId) });
  });
  useWsEvent('agent.status.changed', () => void qc.invalidateQueries({ queryKey: tasksKeys.assignees(org.id) }));
}
