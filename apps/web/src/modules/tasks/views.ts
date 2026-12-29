import { useMemo } from 'react';
import type { Id, Project, Task, TaskSourceKind } from '@hive/contracts';
import { useSession, type NavView } from '@/shell';
import { useAllBoards, useBoard } from './api';
import { SOURCE_LABEL } from './format';
import { useRememberedBoard } from './view';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export const TASK_VIEWS = ['mine', 'agents', 'conversations'] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

const SOURCES = ['linear', 'sentry', 'github'] as const satisfies readonly TaskSourceKind[];
type ExternalSource = (typeof SOURCES)[number];

export interface TasksSearch {
  view?: TaskView;
  source?: ExternalSource;
}

export function validateTasksSearch(search: Record<string, unknown>): TasksSearch {
  const view = TASK_VIEWS.find((v) => v === search['view']);
  const source = SOURCES.find((s) => s === search['source']);
  return { ...(view ? { view } : {}), ...(source ? { source } : {}) };
}

export function matchesView(task: Task, view: TaskView | undefined, meId: Id): boolean {
  if (view === 'mine') return task.assignee?.kind === 'user' && task.assignee.id === meId;
  if (view === 'agents') return task.assignee?.kind === 'agent';
  if (view === 'conversations') return !!task.context.conversation;
  return true;
}

export function taskViewCounts(tasks: readonly Task[], meId: Id): Record<TaskView | ExternalSource, number> {
  const count = (pick: (task: Task) => boolean) => tasks.filter(pick).length;
  return {
    mine: count((task) => matchesView(task, 'mine', meId)),
    agents: count((task) => matchesView(task, 'agents', meId)),
    conversations: count((task) => matchesView(task, 'conversations', meId)),
    linear: count((task) => task.source.kind === 'linear'),
    sentry: count((task) => task.source.kind === 'sentry'),
    github: count((task) => task.source.kind === 'github'),
  };
}

const NO_PROJECTS: Project[] = [];

export function useTasksViews(): NavView[] {
  const { project, projects, user } = useSession();
  const projectId = project?.id ?? null;
  const { remembered } = useRememberedBoard(projectId);
  const board = useBoard(projectId, remembered ?? null);
  const everywhere = useAllBoards(projectId ? NO_PROJECTS : projects);
  const tasks = useMemo(() => (projectId ? board.data?.tasks : everywhere.flatMap(({ query }) => query.data?.tasks ?? [])), [projectId, board.data, everywhere]);
  return useMemo(() => {
    const counts = taskViewCounts(tasks ?? [], user.id);
    const viewsGroup = t('views.group');
    const views: NavView[] = [
      { id: 'all', label: t('views.all'), to: '/tasks', group: viewsGroup, ...(tasks ? { count: tasks.length } : {}) },
      ...TASK_VIEWS.map((id) => ({ id, label: t(`views.${id}`), to: '/tasks', search: { view: id }, group: viewsGroup, count: counts[id] })),
    ];
    const sources = SOURCES.filter((s) => counts[s] > 0).map((s) => ({ id: `source-${s}`, label: SOURCE_LABEL[s], to: '/tasks', search: { source: s }, group: t('views.sources'), count: counts[s] }));
    return [...views, ...sources];
  }, [tasks, user.id]);
}
