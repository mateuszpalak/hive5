import { useEffect, useMemo, useState } from 'react';
import { FolderKanban } from 'lucide-react';
import type { Id, Task } from '@hive/contracts';
import { ApiError, useBreadcrumbTail, useSession } from '@/shell';
import { EmptyState, EmptyStateIcon, ErrorState, Spinner, celebrate, toast } from '@/ui';
import { useBoard, useMoveTask, useTaskDetail, useTasksRealtime } from './api';
import { Board } from './Board';
import { BoardsDialog, BoardSwitcher } from './boards';
import { ColumnsDialog, CreateTaskDialog } from './dialogs';
import { collectLabels, collectLinearProjects, EMPTY_FILTERS, matchesFilters, pickView, taskKeyPrefix, type TaskFilters } from './logic';
import { AllTasks } from './AllTasks';
import { TaskViewTabs } from './TaskViewTabs';
import { TaskDrawerHost } from './TaskDrawerHost';
import { BoardHeader, FilterBar } from './TasksToolbar';
import type { BoardView } from './types';
import { useRememberedBoard } from './view';
import { clearNewTaskRequest, useNewTaskRequest } from './new-task';
import { matchesView } from './views';
import { useTaskRoute } from './use-task-route';
import { SOURCE_LABEL } from './format';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export function TasksPage() {
  const { project, projects } = useSession();
  if (projects.length === 0) return <EmptyState className="h-full" icon={<FolderKanban />} title={tr('startWithAProject')} description={tr('aTaskBoardBelongsTo')} />;
  return project ? <ProjectTasks /> : <AllTasks />;
}

function ProjectTasks() {
  const route = useTaskRoute();
  const { taskId, search, open, setSource } = route;
  const { project, projects, setProject, user } = useSession();
  const detail = useTaskDetail(taskId ?? null);
  const linkedProjectId = taskId ? detail.data?.task.projectId : undefined;
  const projectId: Id | null = linkedProjectId ?? project?.id ?? null;
  useEffect(() => {
    if (linkedProjectId && linkedProjectId !== project?.id) setProject(linkedProjectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedProjectId]);

  const { remembered, setView } = useRememberedBoard(projectId);
  const [missing, setMissing] = useState<BoardView | null>(null);
  const view: BoardView | null = remembered && remembered !== missing ? remembered : null;
  const board = useBoard(projectId, view);
  const boards = board.data?.boards;
  const move = useMoveTask(projectId ?? 'none');
  useTasksRealtime(projectId, taskId ?? null);
  useEffect(() => {
    if (view && board.error instanceof ApiError && board.error.status === 404) setMissing(view);
  }, [view, board.error]);
  useEffect(() => {
    if (view && boards && pickView(boards, view) === null) setView(null);
  }, [view, boards, setView]);

  const [filters, setFilters] = useState<TaskFilters>(EMPTY_FILTERS);
  const [createFor, setCreateFor] = useState<string | null | undefined>(undefined);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [boardsOpen, setBoardsOpen] = useState(false);
  useEffect(() => setFilters(EMPTY_FILTERS), [projectId]);
  const newTaskRequested = useNewTaskRequest();
  const canCreate = !!board.data;
  useEffect(() => {
    if (!newTaskRequested || !canCreate) return;
    clearNewTaskRequest();
    setCreateFor(null);
  }, [newTaskRequested, canCreate]);

  const linkedBoardId = taskId ? detail.data?.task.boardId : undefined;
  useEffect(() => {
    if (!linkedBoardId || !boards || boards.length < 2 || view === 'all') return;
    const shown = board.data?.board?.id;
    if (shown && shown !== linkedBoardId && boards.some((b) => b.id === linkedBoardId)) setView(linkedBoardId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedBoardId, boards]);

  const allBoards = board.data?.board === null;
  const shownBoard = board.data?.board ?? null;
  const boardById = useMemo(() => new Map((boards ?? []).map((b) => [b.id, b])), [boards]);
  const boardColumns = board.data?.boardColumns;
  const columnsFor = useMemo(() => (allBoards && boardColumns ? (t: Task) => boardColumns[t.boardId] ?? board.data?.columns ?? [] : undefined), [allBoards, boardColumns, board.data?.columns]);
  const boardNameFor = useMemo(() => (allBoards ? (t: Task) => boardById.get(t.boardId)?.name : undefined), [allBoards, boardById]);

  const keyPrefix = taskKeyPrefix(board.data?.project.slug ?? projects.find((p) => p.id === projectId)?.slug ?? '');
  const allTasks = useMemo(() => board.data?.tasks ?? [], [board.data?.tasks]);
  const source = search.source ?? 'all';
  const visible = useMemo(
    () => allTasks.filter((t) => matchesView(t, search.view, user.id) && matchesFilters(t, { ...filters, source }, user.id, keyPrefix)),
    [allTasks, filters, source, search.view, user.id, keyPrefix],
  );
  const labels = useMemo(() => collectLabels(allTasks), [allTasks]);
  const linearProjects = useMemo(() => collectLinearProjects(allTasks), [allTasks]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const t of allTasks) c[t.status] = (c[t.status] ?? 0) + 1;
    return c;
  }, [allTasks]);

  const createBoardId = shownBoard?.id ?? boards?.find((b) => b.isDefault)?.id ?? null;
  const createColumns = (createBoardId && boardColumns?.[createBoardId]) || board.data?.columns || [];

  const boardTitle = board.data ? (allBoards ? tr('allBoards') : (shownBoard?.name ?? board.data.project.name)) : null;
  const filterLabel = search.view ? tr(`views.${search.view}`) : search.source ? SOURCE_LABEL[search.source] : null;
  useBreadcrumbTail(boardTitle, ...(filterLabel ? [filterLabel] : []));

  const projectName = board.data?.project.name ?? projects.find((p) => p.id === projectId)?.name ?? '';

  const title = allBoards ? tr('allBoards') : (shownBoard?.name ?? projectName);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <BoardHeader
            title={title}
            projectName={projectName}
            canCreate={!!board.data}
            canEditColumns={!!board.data && !allBoards}
            columnsHint={allBoards ? tr('columnsAreSetOnA') : undefined}
            hasBoards={!!boards}
            onCreate={() => setCreateFor(null)}
            onColumns={() => setColumnsOpen(true)}
            onBoards={() => setBoardsOpen(true)}
          />
          <TaskViewTabs search={search} />
          {boards && <BoardSwitcher boards={boards} value={allBoards ? 'all' : (shownBoard?.id ?? view)} onChange={(v) => setView(v)} className="mx-4 mt-2 sm:mx-6" />}
          <FilterBar filters={filters} onChange={setFilters} source={source} onSource={setSource} labels={labels} linearProjects={linearProjects} shown={visible.length} total={allTasks.length} />
          <div className="min-h-0 flex-1">
            {board.isLoading ? (
              <div className="flex h-full items-center justify-center">
                <Spinner />
              </div>
            ) : board.error ? (
              <ErrorState className="h-full" title={tr('couldNotLoadTheBoard')} error={board.error} retrying={board.isRefetching} onRetry={() => void board.refetch()} />
            ) : board.data ? (
              <div className="flex h-full min-h-0 flex-col">
                {allTasks.length === 0 && (
                  <div className="mx-4 mt-1 mb-2 flex items-center gap-5 rounded-xl border border-line px-5 py-4 sm:mx-6">
                    <EmptyStateIcon>
                      <FolderKanban />
                    </EmptyStateIcon>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold">{tr('theBoardIsWaitingFor')}</h3>
                      <p className="text-sm text-muted">{tr('createOneWithTheNew')}</p>
                    </div>
                  </div>
                )}
                <div className="min-h-0 flex-1">
                  <Board
                    columns={board.data.columns}
                    tasks={visible}
                    allTasks={allTasks}
                    keyPrefix={keyPrefix}
                    onOpen={open}
                    columnsFor={columnsFor}
                    boardNameFor={boardNameFor}
                    selectedId={taskId ?? null}
                    onMove={(input) => {
                      const moving = allTasks.find((t) => t.id === input.taskId);
                      if (moving && columnsFor && !columnsFor(moving).some((c) => c.key === input.status)) {
                        const name = boardNameFor?.(moving) ?? '';
                        toast.error(tr('thisBoardHasNoSuch'), { description: tr('theTaskIsOnThe', { name }) });
                        return;
                      }
                      const doneKeys = new Set((board.data?.columns ?? []).filter((c) => c.isDone).map((c) => c.key));
                      const from = allTasks.find((t) => t.id === input.taskId)?.status ?? '';
                      const clearsColumn = doneKeys.has(input.status) && !doneKeys.has(from) && !allTasks.some((t) => t.id !== input.taskId && t.status === from);
                      move.mutate(input, clearsColumn ? { onSuccess: () => void celebrate({ kind: 'task-column-cleared' }) } : undefined);
                    }}
                    onAdd={(status) => setCreateFor(status)}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </div>
        <TaskDrawerHost route={route} labels={labels} />
      </div>

      {board.data && projectId && (
        <>
          <CreateTaskDialog
            open={createFor !== undefined}
            onClose={() => setCreateFor(undefined)}
            projectId={projectId}
            columns={createColumns}
            initialStatus={createFor ?? undefined}
            labelSuggestions={labels}
            boards={boards ?? []}
            boardColumns={boardColumns}
            initialBoardId={createBoardId}
          />
          <ColumnsDialog
            open={columnsOpen}
            onClose={() => setColumnsOpen(false)}
            projectId={projectId}
            boardId={shownBoard?.id ?? null}
            boardName={(boards?.length ?? 0) > 1 ? shownBoard?.name : undefined}
            columns={board.data.columns}
            counts={counts}
          />
          {boards && <BoardsDialog open={boardsOpen} onClose={() => setBoardsOpen(false)} projectId={projectId} boards={boards} counts={board.data.boardCounts ?? {}} />}
        </>
      )}
    </div>
  );
}
