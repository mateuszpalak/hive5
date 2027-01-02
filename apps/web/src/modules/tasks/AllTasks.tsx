import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, FolderKanban, Plus } from 'lucide-react';
import type { Id, Project, Task } from '@hive/contracts';
import { useBreadcrumbTail, useSession } from '@/shell';
import { Button, EmptyState, ErrorState, PageHeader, Spinner } from '@/ui';
import { useAllBoards, useTasksRealtime } from './api';
import { columnColor } from './Board';
import { CreateTaskDialog } from './dialogs';
import { SOURCE_LABEL } from './format';
import { collectLabels, collectLinearProjects, EMPTY_FILTERS, groupByColumn, matchesFilters, taskKeyPrefix, type TaskFilters } from './logic';
import { allTasksMessages } from './all-tasks.messages';
import { tasksMessages } from './messages';
import { clearNewTaskRequest, useNewTaskRequest } from './new-task';
import { TaskCard } from './TaskCard';
import { TaskViewTabs } from './TaskViewTabs';
import { TaskDrawerHost } from './TaskDrawerHost';
import { FilterBar } from './TasksToolbar';
import type { BoardResponse } from './types';
import { useTaskRoute } from './use-task-route';
import { matchesView } from './views';

const { t: tr } = tasksMessages;
const { t: all } = allTasksMessages;

const CARDS_PER_COLUMN = 4;

interface ProjectTasks {
  project: Project;
  board: BoardResponse;
  shown: Task[];
}

export function AllTasks() {
  const { projects, user, setProject } = useSession();
  const navigate = useNavigate();
  const route = useTaskRoute();
  const { taskId, search, open, setSource } = route;
  const [filters, setFilters] = useState<TaskFilters>(EMPTY_FILTERS);
  const boards = useAllBoards(projects);
  useTasksRealtime(null, taskId ?? null);

  const source = search.source ?? 'all';
  const loaded = useMemo(() => boards.flatMap(({ project, query }) => (query.data ? [{ project, board: query.data }] : [])), [boards]);
  const tasks = useMemo(() => loaded.flatMap((g) => g.board.tasks), [loaded]);
  const labels = useMemo(() => collectLabels(tasks), [tasks]);
  const linearProjects = useMemo(() => collectLinearProjects(tasks), [tasks]);
  const groups: ProjectTasks[] = useMemo(
    () =>
      loaded.map(({ project, board }) => ({
        project,
        board,
        shown: board.tasks.filter((t) => matchesView(t, search.view, user.id) && matchesFilters(t, { ...filters, source }, user.id, taskKeyPrefix(project.slug))),
      })),
    [loaded, search.view, filters, source, user.id],
  );
  const shownTotal = groups.reduce((n, g) => n + g.shown.length, 0);
  const withoutTasks = loaded.filter((g) => g.board.tasks.length === 0).map((g) => g.project);
  const failed = boards.filter(({ query }) => query.error && !query.data);
  const loading = boards.some(({ query }) => query.isLoading);

  const [createIn, setCreateIn] = useState<Id | null>(null);
  const createBoard = loaded.find((g) => g.project.id === createIn)?.board;
  const firstProjectId = loaded[0]?.project.id ?? null;
  const newTaskRequested = useNewTaskRequest();
  useEffect(() => {
    if (!newTaskRequested || !firstProjectId) return;
    clearNewTaskRequest();
    setCreateIn(firstProjectId);
  }, [newTaskRequested, firstProjectId]);

  const openBoard = (projectId: Id) => {
    setProject(projectId);
    void navigate({ to: '/tasks' });
  };
  const title = search.view ? tr(`views.${search.view}`) : tr('views.all');
  useBreadcrumbTail(title, ...(search.source ? [SOURCE_LABEL[search.source]] : []));

  const newTask = (
    <Button variant="primary" icon={<Plus className="size-4" />} disabled={!firstProjectId} onClick={() => setCreateIn(firstProjectId)}>
      {tr('newTask')}
    </Button>
  );
  const createDefaultBoardId = createBoard?.boards?.find((b) => b.isDefault)?.id ?? null;
  return (
    <div className="relative flex h-full min-h-0 w-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <PageHeader title={tr('nav')} width="full" actions={newTask} />
        <TaskViewTabs search={search} />
        <FilterBar filters={filters} onChange={setFilters} source={source} onSource={setSource} labels={labels} linearProjects={linearProjects} shown={shownTotal} total={tasks.length} />
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2 pb-10 sm:px-6">
          {loading && loaded.length === 0 ? (
            <div className="flex justify-center p-10">
              <Spinner />
            </div>
          ) : (
            <div className="space-y-8">
              {groups
                .filter((g) => g.shown.length > 0)
                .map((g) => (
                  <ProjectSection key={g.project.id} group={g} selectedId={taskId} onOpen={open} onOpenBoard={() => openBoard(g.project.id)} />
                ))}
              {!loading && failed.length === 0 && shownTotal === 0 && (
                <EmptyState icon={<FolderKanban />} title={tasks.length === 0 ? all('empty') : all('noMatch')} description={tasks.length === 0 ? tr('createOneWithTheNew') : all('noMatchHint')} />
              )}
              {failed.map(({ project, query }) => (
                <ErrorState key={project.id} title={all('loadFailed', { project: project.name })} error={query.error} retrying={query.isRefetching} onRetry={() => void query.refetch()} />
              ))}
              {withoutTasks.length > 0 && <WithoutTasks projects={withoutTasks} onOpen={openBoard} />}
            </div>
          )}
        </div>
      </div>
      <TaskDrawerHost route={route} labels={labels} />
      {createIn && createBoard && (
        <CreateTaskDialog
          open
          onClose={() => setCreateIn(null)}
          projectId={createIn}
          projects={loaded.map((g) => g.project)}
          onProject={setCreateIn}
          columns={(createDefaultBoardId && createBoard.boardColumns?.[createDefaultBoardId]) || createBoard.columns}
          labelSuggestions={labels}
          boards={createBoard.boards ?? []}
          boardColumns={createBoard.boardColumns}
          initialBoardId={createDefaultBoardId}
        />
      )}
    </div>
  );
}

function ProjectSection({ group, selectedId, onOpen, onOpenBoard }: { group: ProjectTasks; selectedId: Id | undefined; onOpen: (task: Task) => void; onOpenBoard: () => void }) {
  const { project, board, shown } = group;
  const byColumn = groupByColumn(shown, board.columns);
  const columns = board.columns.filter((c) => byColumn[c.key]!.length > 0);
  const keyPrefix = taskKeyPrefix(project.slug);
  const boardName = (task: Task) => ((board.boards?.length ?? 0) > 1 ? board.boards?.find((b) => b.id === task.boardId)?.name : undefined);
  return (
    <section aria-label={project.name}>
      <div className="mb-3 flex min-w-0 items-center gap-2">
        <h2 className="truncate text-base font-semibold text-ink">{project.name}</h2>
        <span className="text-sm text-muted">{shown.length}</span>
        <Button variant="ghost" size="sm" className="ml-auto shrink-0" onClick={onOpenBoard}>
          {all('openBoard')}
          <ArrowRight className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-4">
        {columns.map((column) => {
          const tasks = byColumn[column.key]!;
          const rest = tasks.length - CARDS_PER_COLUMN;
          return (
            <div key={column.key} className="flex min-w-0 flex-col gap-2">
              <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: columnColor(column) }} />
                <span className="truncate">{column.name}</span>
                <span className="font-normal text-muted">{tasks.length}</span>
              </h3>
              {tasks.slice(0, CARDS_PER_COLUMN).map((task) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  taskKey={`${keyPrefix}-${task.number}`}
                  columns={board.columns}
                  onOpen={() => onOpen(task)}
                  boardName={boardName(task)}
                  selected={task.id === selectedId}
                  className="cursor-pointer active:cursor-pointer"
                />
              ))}
              {rest > 0 && (
                <Button variant="ghost" size="sm" className="self-start" onClick={onOpenBoard}>
                  {all('more', { count: rest })}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function WithoutTasks({ projects, onOpen }: { projects: Project[]; onOpen: (id: Id) => void }) {
  return (
    <p className="flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-line pt-3 text-small text-muted">
      {all('withoutTasks')}
      {projects.map((p) => (
        <Button key={p.id} variant="ghost" size="sm" onClick={() => onOpen(p.id)}>
          {p.name}
        </Button>
      ))}
    </p>
  );
}
