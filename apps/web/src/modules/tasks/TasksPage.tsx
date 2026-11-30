import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from '@tanstack/react-router';
import { Columns3, FolderKanban, KanbanSquare, Layers, Plus, RefreshCw, Search, X } from 'lucide-react';
import type { Id, Task } from '@hive/contracts';
import { ApiError, RightPanel, useRightSidebarOpen, useSession } from '@/shell';
import { Button, EmptyState, HiveScene, Input, Select, Spinner, celebrate, cn, toast } from '@/ui';
import { useBoard, useLinearStatus, useLinearSync, useMoveTask, useTaskDetail, useTasksRealtime } from './api';
import { Board } from './Board';
import { BoardsDialog, BoardSwitcher } from './boards';
import { ColumnsDialog, CreateTaskDialog } from './dialogs';
import { relativeTime, SOURCE_LABEL } from './format';
import { collectLabels, EMPTY_FILTERS, hasActiveFilters, matchesFilters, pickView, taskKeyPrefix, type TaskFilters } from './logic';
import { LinearGlyph, useActorLookup } from './parts';
import { TaskDrawer } from './TaskDrawer';
import type { BoardView } from './types';

export function TasksPage() {
  const { taskId } = useParams({ strict: false }) as { taskId?: string };
  const navigate = useNavigate();
  const { project, projects, setProject, user, settings, updateSettings } = useSession();
  const inSidebar = useRightSidebarOpen();
  const detail = useTaskDetail(taskId ?? null);
  // A deep link to a task shows (and selects) its project; otherwise the session project.
  const linkedProjectId = taskId ? detail.data?.task.projectId : undefined;
  const projectId: Id | null = linkedProjectId ?? project?.id ?? projects[0]?.id ?? null;
  useEffect(() => {
    if (linkedProjectId && linkedProjectId !== project?.id) setProject(linkedProjectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedProjectId]);

  // D36: the board shown, remembered per person and project (UserSettings.tasks.lastBoard); null = default board
  const remembered = projectId ? settings.tasks?.lastBoard?.[projectId] : undefined;
  const [missing, setMissing] = useState<BoardView | null>(null);
  const view: BoardView | null = remembered && remembered !== missing ? remembered : null;
  const board = useBoard(projectId, view);
  const boards = board.data?.boards;
  const move = useMoveTask(projectId ?? 'none');
  useTasksRealtime(projectId, taskId ?? null);
  const setView = useCallback(
    (next: BoardView | null) => {
      if (!projectId) return;
      const lastBoard = { ...(settings.tasks?.lastBoard ?? {}) };
      if (next) lastBoard[projectId] = next;
      else delete lastBoard[projectId];
      void updateSettings({ tasks: { ...(settings.tasks ?? {}), lastBoard } }).catch(() => {});
    },
    [projectId, settings.tasks, updateSettings],
  );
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

  // new task: on the shown board; in „Wszystkie tablice” on the default board
  const createBoardId = shownBoard?.id ?? boards?.find((b) => b.isDefault)?.id ?? null;
  const createColumns = (createBoardId && boardColumns?.[createBoardId]) || board.data?.columns || [];

  const open = useCallback((task: Task) => void navigate({ to: `/tasks/${task.id}` }), [navigate]);
  const close = useCallback(() => void navigate({ to: '/tasks' }), [navigate]);

  if (projects.length === 0) {
    return (
      <EmptyState
        className="h-full"
        icon={<FolderKanban />}
        illustration={<HiveScene />}
        title="Zacznij od projektu"
        description="Tablica zadań należy do projektu. Utwórz projekt w panelu bocznym lub w Ustawieniach — i do dzieła."
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-col gap-2 border-b border-border bg-surface px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <KanbanSquare className="size-5 text-muted" aria-hidden />
          <Select
            value={projectId ?? ''}
            onChange={(e) => {
              setProject(e.target.value);
              if (taskId) close();
            }}
            className="w-auto max-w-[60vw] border-transparent bg-transparent pl-1 text-lg font-semibold hover:border-border"
            aria-label="Projekt"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <span className="flex-1" />
          <LinearIndicator />
          {boards && (
            <>
              <Button variant="ghost" size="sm" icon={<Layers className="size-4" />} onClick={() => setBoardsOpen(true)} className="hidden sm:inline-flex">
                Tablice
              </Button>
              <Button variant="ghost" size="icon" aria-label="Tablice" onClick={() => setBoardsOpen(true)} className="sm:hidden">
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
            title={allBoards ? 'Kolumny ustawia się na konkretnej tablicy' : undefined}
            className="hidden sm:inline-flex"
          >
            Kolumny
          </Button>
          <Button variant="ghost" size="icon" aria-label="Kolumny" onClick={() => setColumnsOpen(true)} disabled={!board.data || allBoards} className="sm:hidden">
            <Columns3 className="size-4" />
          </Button>
          <Button variant="primary" size="sm" icon={<Plus className="size-4" />} onClick={() => setCreateFor(null)} disabled={!board.data}>
            Nowe zadanie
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
            <EmptyState className="h-full" title="Nie udało się wczytać tablicy" description={board.error.message} action={<Button onClick={() => void board.refetch()}>Spróbuj ponownie</Button>} />
          ) : board.data ? (
            <div className="flex h-full min-h-0 flex-col">
              {/* no button of its own: the header's "Nowe zadanie" stays the one primary action on screen */}
              {allTasks.length === 0 && (
                <div className="mx-4 mt-3 flex items-center gap-5 rounded-2xl border border-border bg-surface px-5 py-4 sm:mx-6">
                  <HiveScene size="sm" className="ml-6 hidden shrink-0 sm:block" />
                  <div className="min-w-0 flex-1">
                    <h3 className="font-semibold">Tablica czeka na pierwsze zadanie</h3>
                    <p className="text-sm text-muted">Utwórz je przyciskiem „Nowe zadanie” i przypisz osobie albo agentowi — pszczoły zajmą się resztą.</p>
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
                      toast.error('Ta tablica nie ma takiej kolumny', { description: `Zadanie jest na tablicy „${name}”. Przenieś je na inną tablicę w szczegółach zadania.` });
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
          <RightPanel title="Zadanie">
            {taskId ? (
              <TaskDrawer embedded taskId={taskId} onClose={close} labelSuggestions={labels} />
            ) : (
              <p className="text-sm text-muted">Otwórz zadanie na tablicy, żeby zobaczyć i edytować jego szczegóły.</p>
            )}
          </RightPanel>
        ) : (
          taskId && <TaskDrawer taskId={taskId} onClose={close} labelSuggestions={labels} />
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
        <Input value={filters.q} onChange={(e) => set({ q: e.target.value })} placeholder="Szukaj zadań…" controlSize="sm" className="pl-8" aria-label="Szukaj zadań" />
      </div>
      <Select
        value={filters.assignee}
        onChange={(e) => set({ assignee: e.target.value })}
        controlSize="sm"
        className={cn('w-auto shrink-0', filters.assignee !== 'all' && 'border-accent')}
        aria-label="Filtr: przypisanie"
      >
        <option value="all">Wszyscy</option>
        <option value="me">Przypisane do mnie</option>
        <option value="none">Nieprzypisane</option>
        {(options?.users.length ?? 0) > 0 && (
          <optgroup label="Osoby">
            {options!.users.map((u) => (
              <option key={u.id} value={`user:${u.id}`}>
                {u.name}
              </option>
            ))}
          </optgroup>
        )}
        {(options?.agents.length ?? 0) > 0 && (
          <optgroup label="Agenci">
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
        aria-label="Filtr: etykieta"
      >
        <option value="all">Wszystkie etykiety</option>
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
        aria-label="Filtr: źródło"
      >
        <option value="all">Każde źródło</option>
        {(Object.keys(SOURCE_LABEL) as (keyof typeof SOURCE_LABEL)[]).map((k) => (
          <option key={k} value={k}>
            {SOURCE_LABEL[k]}
          </option>
        ))}
      </Select>
      {active && (
        <>
          <span className="shrink-0 text-xs text-muted tabular-nums">
            {shown} z {total}
          </span>
          <Button variant="ghost" size="sm" icon={<X className="size-3.5" />} onClick={() => onChange(EMPTY_FILTERS)}>
            Wyczyść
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
      ? `Linear — ostatnia synchronizacja ${relativeTime(data.lastSyncAt)}${data.syncIntervalMinutes ? `, co ${data.syncIntervalMinutes} min` : ''}`
      : 'Linear — jeszcze nie synchronizowano';
  const canSync = hasRole('admin') && data.configured;
  return (
    <Button
      variant="ghost"
      size="sm"
      title={title}
      aria-label={canSync ? 'Synchronizuj z Linear' : title}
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
