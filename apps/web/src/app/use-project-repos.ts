import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Id, ProjectRepo, ProjectReposResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { useWsEvent } from '@/lib/hooks';
import { useServerCapability } from '@/lib/server-contract';
import { useSession } from './session';
import { projectRepoKeys } from './project-repos';

/**
 * PLQ-453 (D36): the repositories of a project for pickers in modules ("Assign a task", tasks).
 * Empty while loading, without a project, or against a server without `project-repos`. Kept fresh
 * by `project.repos.updated`. Shares its cache with Settings → Projects → "Repositories".
 */
export function useProjectRepos(projectId: Id | null | undefined): { repos: ProjectRepo[]; isLoading: boolean } {
  const { org } = useSession();
  const qc = useQueryClient();
  const supported = useServerCapability('project-repos') === true;
  const enabled = supported && Boolean(projectId);
  const key = projectRepoKeys.project(org.id, projectId ?? '');
  const query = useQuery({ queryKey: key, queryFn: () => api.get<ProjectReposResponse>(`/api/projects/${projectId}/repos`), enabled, staleTime: 30_000 });
  useWsEvent(
    'project.repos.updated',
    ({ projectId: changed, repos }) => {
      if (changed === projectId) qc.setQueryData<ProjectReposResponse>(key, { repos });
    },
    enabled,
  );
  return { repos: enabled ? (query.data?.repos ?? []) : [], isLoading: enabled && query.isLoading };
}
