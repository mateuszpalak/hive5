import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Columns3, FolderKanban, KanbanSquare, Layers, Plus, RefreshCw, Search, X } from 'lucide-react';
import type { Id, Task } from '@hive/contracts';
import { ApiError, PickProjectState, RightPanel, useRightSidebarOpen, useSession } from '@/shell';
import { Button, EmptyState, HiveScene, Input, Select, Spinner, celebrate, cn, toast, usePresence } from '@/ui';
import { useBoard, useLinearStatus, useLinearSync, useMoveTask, useTaskDetail, useTasksRealtime } from './api';
import { Board } from './Board';
import { BoardsDialog, BoardSwitcher } from './boards';
import { ColumnsDialog, CreateTaskDialog } from './dialogs';
import { relativeTime, SOURCE_LABEL } from './format';
import { collectLabels, EMPTY_FILTERS, hasActiveFilters, matchesFilters, pickView, taskKeyPrefix, type TaskFilters } from './logic';
import { LinearGlyph, useActorLookup } from './parts';
import { TaskDrawer } from './TaskDrawer';
import type { BoardView } from './types';
import { useRememberedBoard } from './view';
import { tasksMessages } from './messages';

const { t: tr } = tasksMessages;

export function TasksPage() {
  const { taskId } = useParams({ strict: false }) as { taskId?: string };
  const navigate = useNavigate();
  const { project, projects, setProject, user } = useSession();
  const inSidebar = useRightSidebarOpen();
  const detail = useTaskDetail(taskId ?? null);
  // D36: the top bar is the only project context (no project select here). A deep link to a task
  // shows its project and selects it in the top bar; "All projects" asks to pick one.
  const linkedProjectId = taskId ? detail.data?.task.projectId : undefined;
  const projectId: Id | null = linkedProjectId ?? project?.id ?? null;
  useEffect(() => {
    if (linkedProjectId && linkedProjectId !== project?.id) setProject(linkedProjectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedProjectId]);

  // D36: the board shown, remembered per person and project (UserSettings.tasks.lastBoard); null = default board
  const { remembered, setView } = useRememberedBoard(projectId);
  const [missing, setMissing] = useState<BoardView | null>(null);
  const view: BoardView | null = remembered && remembered !== missing ? remembered : null;
  const board = useBoard(projectId, view);
  const boards = board.data?.boards;
  const move = useMoveTask(projectId ?? 'none');
  useTasksRealtime(projectId, taskId ?? null);
  // the remembered board was deleted (404), or only one board is left: show the default board
  useEffect(() => {
    if (view && board.error instanceof ApiError && board.error.status === 404) setMissing(view);
  }, [view, board.error]);
  useEffect(() => {
    if (view && boards && pickView(boards, view) === null) setView(null);
  }, [view, boards, setView]);

  const [filters, setFilters] = useState<TaskFilters>(EMPTY_FILTERS);
  const [createFor, setCreateFor] = useState<string | null | undefined>(undefined); // undefined = closed, null = default column
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [boardsOpen, setBoardsOpen] = useState(false);
  useEffect(() => setFilters(EMPTY_FILTERS), [projectId]);

  // a deep link to a task on another board opens that board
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
  const visible = useMemo(() => allTasks.filter((t) => matchesFilters(t, filters, user.id, keyPrefix)), [allTasks, filters, user.id, keyPrefix]);
  const labels = useMemo(() => collectLabels(allTasks), [allTasks]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const t of allTasks) c[t.status] = (c[t.status] ?? 0) + 1;
    return c;
  }, [allTasks]);

  // new task: on the shown board; in "All boards" on the default board
  const createBoardId = shownBoard?.id ?? boards?.find((b) => b.isDefault)?.id ?? null;
  const createColumns = (createBoardId && boardColumns?.[createBoardId]) || board.data?.columns || [];

  const open = useCallback((task: Task) => void navigate({ to: `/tasks/${task.id}` }), [navigate]);
  const close = useCallback(() => void navigate({ to: '/tasks' }), [navigate]);
  // the board's own panel keeps the last task while it slides out (phones)
  const [drawerTaskId, setDrawerTaskId] = useState(taskId);
  if (taskId && taskId !== drawerTaskId) setDrawerTaskId(taskId);
  const drawer = usePresence(!!taskId);

  if (projects.length === 0) {
    return <EmptyState className="h-full" icon={<FolderKanban />} illustration={<HiveScene />} title={tr('startWithAProject')} description={tr('aTaskBoardBelongsTo')} />;
  }
  if (!projectId) {
    if (taskId && detail.isLoading) {
      return (
        <div className="flex h-full items-center justify-center">
          <Spinner />
        </div>
      );
    }
    return <PickProjectState className="h-full" title={tr('pickAProject')} description={tr('taskBoardsBelongToA')} />;
  }
  const projectName = board.data?.project.name ?? projects.find((p) => p.id === projectId)?.name ?? '';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-col gap-2 border-b border-border bg-surface px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <KanbanSquare className="size-5 text-muted" aria-hidden />
          <h1 className="min-w-0 truncate pl-1 text-lg font-semibold" title={tr('youPickTheProjectIn')}>
            {projectName}
          </h1>
          <span className="flex-1" />
          <LinearIndicator />
          {boards && (
            <>
              <Button variant="ghost" size="sm" icon={<Layers className="size-4" />} onClick={() => setBoardsOpen(true)} className="hidden sm:inline-flex">
                {tr('boards')}
              </Button>
              <Button variant="ghost" size="icon" aria-label={tr('boards')} onClick={() => setBoardsOpen(true)} className="sm:hidden">
                <Layers className="size-4" />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon={<Columns3 className="size-4" />}
            onClick={() => setColumnsOpen(true)}
            disabled={!board.data || allBoards}
            title={allBoards ? tr('columnsAreSetOnA') : undefined}
            className="hidden sm:inline-flex"
          >
            {tr('columns')}
          </Button>
          <Button variant="ghost" size="icon" aria-label={tr('columns')} onClick={() => setColumnsOpen(true)} disabled={!board.data || allBoards} className="sm:hidden">
            <Columns3 className="size-4" />
          </Button>
          <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => setCreateFor(null)} disabled={!board.data}>
            {tr('newTask')}
          </Button>
        </div>
        {boards && <BoardSwitcher boards={boards} value={allBoards ? 'all' : (shownBoard?.id ?? view)} onChange={(v) => setView(v)} className="-mx-1 px-1" />}
        <FilterBar filters={filters} onChange={setFilters} labels={labels} shown={visible.length} total={allTasks.length} />
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          {board.isLoading ? (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          ) : board.error ? (
            <EmptyState className="h-full" title={tr('couldNotLoadTheBoard')} description={board.error.message} action={<Button onClick={() => void board.refetch()}>{tr('tryAgain')}</Button>} />
          ) : board.data ? (
            <div className="flex h-full min-h-0 flex-col">
              {/* no button of its own: the header's "Nowe zadanie" stays the one primary action on screen */}
              {allTasks.length === 0 && (
                <div className="mx-4 mt-3 flex items-center gap-5 rounded-2xl border border-border bg-surface px-5 py-4 sm:mx-6">
                  <HiveScene size="sm" className="ml-6 hidden shrink-0 sm:block" />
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
                  onMove={(input) => {
                    const moving = allTasks.find((t) => t.id === input.taskId);
                    if (moving && columnsFor && !columnsFor(moving).some((c) => c.key === input.status)) {
                      const name = boardNameFor?.(moving) ?? '';
                      toast.error(tr('thisBoardHasNoSuch'), { description: tr('theTaskIsOnThe', { name }) });
                      return;
                    }
                    const doneKeys = new Set((board.data?.columns ?? []).filter((c) => c.isDone).map((c) => c.key));
                    const from = allTasks.find((t) => t.id === input.taskId)?.status ?? '';
                    // the bee flies only when finishing the last task of a column clears it
                    const clearsColumn = doneKeys.has(input.status) && !doneKeys.has(from) && !allTasks.some((t) => t.id !== input.taskId && t.status === from);
                    move.mutate(input, clearsColumn ? { onSuccess: () => void celebrate({ kind: 'task-column-cleared' }) } : undefined);
                  }}
                  onAdd={(status) => setCreateFor(status)}
                />
              </div>
            </div>
          ) : null}
        </div>
        {/* the open task: in the right sidebar while it's open (PLQ-444), the board's own panel otherwise */}
        {inSidebar ? (
          <RightPanel title={tr('task')}>
            {taskId ? <TaskDrawer embedded taskId={taskId} onClose={close} labelSuggestions={labels} /> : <p className="text-sm text-muted">{tr('openATaskOnThe')}</p>}
          </RightPanel>
        ) : (
          drawer.mounted &&
          drawerTaskId && (
            <div ref={drawer.ref} className="contents">
              <TaskDrawer taskId={drawerTaskId} state={drawer.state} onClose={close} labelSuggestions={labels} />
            </div>
          )
        )}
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

function FilterBar({ filters, onChange, labels, shown, total }: { filters: TaskFilters; onChange: (f: TaskFilters) => void; labels: string[]; shown: number; total: number }) {
  const { options } = useActorLookup();
  const set = (patch: Partial<TaskFilters>) => onChange({ ...filters, ...patch });
  const active = hasActiveFilters(filters);
  return (
    <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-0.5 scrollbar-thin sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
      <div className="relative w-44 shrink-0 sm:w-64">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
        <Input value={filters.q} onChange={(e) => set({ q: e.target.value })} placeholder={tr('searchTasks')} controlSize="sm" className="pl-8" aria-label={tr('searchTasks2')} />
      </div>
      <Select
        value={filters.assignee}
        onChange={(e) => set({ assignee: e.target.value })}
        controlSize="sm"
        className={cn('w-auto shrink-0', filters.assignee !== 'all' && 'border-accent')}
        aria-label={tr('filterAssignee')}
      >
        <option value="all">{tr('everyone')}</option>
        <option value="me">{tr('assignedToMe')}</option>
        <option value="none">{tr('unassigned')}</option>
        {(options?.users.length ?? 0) > 0 && (
          <optgroup label={tr('people')}>
            {options!.users.map((u) => (
              <option key={u.id} value={`user:${u.id}`}>
                {u.name}
              </option>
            ))}
          </optgroup>
        )}
        {(options?.agents.length ?? 0) > 0 && (
          <optgroup label={tr('agents')}>
            {options!.agents.map((a) => (
              <option key={a.id} value={`agent:${a.id}`}>
                {a.name}
              </option>
            ))}
          </optgroup>
        )}
      </Select>
      <Select
        value={filters.label}
        onChange={(e) => set({ label: e.target.value })}
        controlSize="sm"
        className={cn('w-auto shrink-0', filters.label !== 'all' && 'border-accent')}
        aria-label={tr('filterLabel')}
      >
        <option value="all">{tr('allLabels')}</option>
        {labels.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </Select>
      <Select
        value={filters.source}
        onChange={(e) => set({ source: e.target.value as TaskFilters['source'] })}
        controlSize="sm"
        className={cn('w-auto shrink-0', filters.source !== 'all' && 'border-accent')}
        aria-label={tr('filterSource')}
      >
        <option value="all">{tr('anySource')}</option>
        {(Object.keys(SOURCE_LABEL) as (keyof typeof SOURCE_LABEL)[]).map((k) => (
          <option key={k} value={k}>
            {SOURCE_LABEL[k]}
          </option>
        ))}
      </Select>
      {active && (
        <>
          <span className="shrink-0 text-xs text-muted tabular-nums">{tr('of', { shown, total })}</span>
          <Button variant="ghost" size="sm" icon={<X className="size-3.5" />} onClick={() => onChange(EMPTY_FILTERS)}>
            {tr('clear')}
          </Button>
        </>
      )}
    </div>
  );
}

function LinearIndicator() {
  const { hasRole } = useSession();
  const { data } = useLinearStatus();
  const sync = useLinearSync();
  if (!data?.installed) return null;
  const problem = data.error ?? data.lastError;
  const title = problem
    ? `Linear: ${problem}`
    : data.lastSyncAt
      ? data.syncIntervalMinutes
        ? tr('linearLastSyncEvery', { ago: relativeTime(data.lastSyncAt), minutes: data.syncIntervalMinutes })
        : tr('linearLastSync', { ago: relativeTime(data.lastSyncAt) })
      : tr('linearNotSynced');
  const canSync = hasRole('admin') && data.configured;
  return (
    <Button
      variant="ghost"
      size="sm"
      title={title}
      aria-label={canSync ? tr('syncWithLinear') : title}
      onClick={() => canSync && sync.mutate()}
      disabled={!canSync || sync.isPending}
      className={cn('gap-1.5', problem && 'text-danger')}
    >
      <LinearGlyph className="size-4" />
      <span className="hidden lg:inline">{data.lastSyncAt ? relativeTime(data.lastSyncAt) : 'Linear'}</span>
      {canSync && <RefreshCw className={cn('size-3.5', sync.isPending && 'animate-spin')} />}
    </Button>
  );
}
