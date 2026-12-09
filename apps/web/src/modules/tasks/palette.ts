import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { KanbanSquare } from 'lucide-react';
import type { Task } from '@hive/contracts';
import { api, GROUP, useSession, type PaletteItem, type PaletteSource, type PaletteSourceInput, type PaletteSourceResult } from '@/shell';
import { taskKeyPrefix } from './logic';

/**
 * PLQ-635 (PLQ-624): tasks in the ⌘K palette (server search, 2+ characters), moved out of the
 * shell: the current project, or the first 8 projects when none is picked.
 */
function useTaskSearchItems({ query, remote }: PaletteSourceInput): PaletteSourceResult {
  const { org, project, projects } = useSession();
  const searchProjects = useMemo(() => (project ? [project] : projects.slice(0, 8)), [project, projects]);
  const enabled = remote && searchProjects.length > 0;
  const tasks = useQuery({
    queryKey: ['palette', 'tasks', org.id, searchProjects.map((p) => p.id).join(','), query],
    queryFn: async () => {
      const lists = await Promise.all(
        searchProjects.map((p) =>
          api
            .get<{ tasks: Task[] }>(`/api/tasks/projects/${p.id}/tasks`, { query: { q: query, limit: 5 } })
            .then((r) => r.tasks.map((t) => ({ task: t, prefix: taskKeyPrefix(p.slug), projectName: p.name })))
            .catch(() => []),
        ),
      );
      return lists.flat();
    },
    enabled,
    staleTime: 15_000,
  });
  const items = useMemo<PaletteItem[]>(
    () =>
      (remote ? (tasks.data ?? []) : []).map(({ task, prefix, projectName }) => {
        const key = `${prefix}-${task.number}`;
        return {
          key: `task:${task.id}`,
          kind: 'task',
          label: task.title,
          hint: `${key} · ${projectName}`,
          keywords: [key, `#${task.number}`],
          group: GROUP.tasks,
          to: `/tasks/${task.id}`,
          icon: KanbanSquare,
          serverRanked: true,
        };
      }),
    [remote, tasks.data],
  );
  return { items, searching: remote && tasks.isFetching };
}

export const tasksPaletteSources: PaletteSource[] = [{ id: 'tasks.search', useItems: useTaskSearchItems }];
