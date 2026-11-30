import { resolveRepoRoute, type Id, type ProjectRepo, type RepoRoute, type Task, type TaskBoard } from '@hive/contracts';
import { useProjectRepos, useServerCapability } from '@/shell';
import type { SelectHTMLAttributes } from 'react';
import { Select, type ControlSize } from '@/ui';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

/**
 * PLQ-453 (D36): the repository of a task. Hidden while the project has at most one repository
 * (small projects look as before), unless the task already names one.
 */

/** The project's repositories when the server supports task repositories (else empty). */
export function useTaskRepos(projectId: Id | null | undefined): ProjectRepo[] {
  const supported = useServerCapability('task-repos') === true;
  const { repos } = useProjectRepos(supported ? projectId : null);
  return repos;
}

/** Where a start of the task's agent would work, before any choice in the dialog. */
export function taskRepoRoute(repos: readonly ProjectRepo[], task: Pick<Task, 'repoId'>, board: Pick<TaskBoard, 'defaultRepoIds'> | null | undefined): RepoRoute {
  return resolveRepoRoute({ repos, taskRepoId: task.repoId ?? null, boardDefaultRepoIds: board?.defaultRepoIds ?? [] });
}

export function repoOptionLabel(repo: Pick<ProjectRepo, 'name' | 'slug' | 'primary'>): string {
  return `${repo.name}${repo.name !== repo.slug ? ` (${repo.slug})` : ''}${repo.primary ? t('primary') : ''}`;
}

/** A select of the project's repositories; `emptyLabel` is the "none" option (omit it for a required choice). */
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
