import { resolveRepoRoute, type Id, type ProjectRepo, type RepoRoute, type Task, type TaskBoard } from '@hive/contracts';
import { useProjectRepos, useServerCapability } from '@/shell';
import type { SelectHTMLAttributes } from 'react';
import { Select, type ControlSize } from '@/ui';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export function useTaskRepos(projectId: Id | null | undefined): ProjectRepo[] {
  const supported = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(supported ? projectId : null);
  return repos;
}

export function taskRepoRoute(repos: readonly ProjectRepo[], task: Pick<Task, 'repoId'>, board: Pick<TaskBoard, 'defaultRepoIds'> | null | undefined): RepoRoute {
  return resolveRepoRoute({ repos, taskRepoId: task.repoId ?? null, boardDefaultRepoIds: board?.defaultRepoIds ?? [] });
}

export function repoOptionLabel(repo: Pick<ProjectRepo, 'name' | 'slug' | 'primary'>): string {
  return `${repo.name}${repo.name !== repo.slug ? ` (${repo.slug})` : ''}${repo.primary ? t('primary') : ''}`;
}

export function RepoSelect({
  repos,
  value,
  onChange,
  emptyLabel,
  ...rest
}: { repos: readonly ProjectRepo[]; value: Id | null; onChange: (repoId: Id | null) => void; emptyLabel?: string } & Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  'value' | 'onChange' | 'children'
> & { controlSize?: ControlSize }) {
  return (
    <Select {...rest} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      {emptyLabel !== undefined ? <option value="">{emptyLabel}</option> : !value && <option value="">{t('pickARepository')}</option>}
      {repos.map((r) => (
        <option key={r.id} value={r.id}>
          {repoOptionLabel(r)}
        </option>
      ))}
    </Select>
  );
}
