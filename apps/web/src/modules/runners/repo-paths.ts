import type { Project, ProjectRepo } from '@hive/contracts';
import { cloneTarget, type CloneTarget } from './repo-clone';

export interface DeviceMapping {
  projects: Record<string, string>;
  repos?: Record<string, string> | undefined;
}

export interface DevicePathRow {
  key: string;
  kind: 'project' | 'repo';
  id: string;
  label: string;
  detail: string | null;
  primary: boolean;
  path: string;
  fallback: string | null;
  clone: CloneTarget | null;
}

export interface DevicePathGroup {
  project: Project;
  rows: DevicePathRow[];
}

export function devicePathGroups(projects: readonly Project[], repos: readonly ProjectRepo[] | null, mapping: DeviceMapping): DevicePathGroup[] {
  const perRepo = repos !== null && mapping.repos !== undefined;
  return projects.map((project) => {
    const own = perRepo ? repos.filter((r) => r.projectId === project.id).sort((a, b) => Number(b.primary) - Number(a.primary) || a.position - b.position) : [];
    const projectPath = mapping.projects[project.id] ?? '';
    if (!own.length) {
      return {
        project,
        rows: [
          {
            key: `project:${project.id}`,
            kind: 'project',
            id: project.id,
            label: project.name,
            detail: project.settings.githubRepo ?? null,
            primary: false,
            path: projectPath,
            fallback: null,
            clone: null,
          },
        ],
      };
    }
    return {
      project,
      rows: own.map((r) => {
        const path = mapping.repos?.[r.id] ?? '';
        return {
          key: `repo:${r.id}`,
          kind: 'repo',
          id: r.id,
          label: r.name,
          detail: r.githubRepo ?? r.slug,
          primary: r.primary,
          path,
          fallback: r.primary && !path && projectPath ? projectPath : null,
          clone: cloneTarget(project.slug, r),
        };
      }),
    };
  });
}

export function pathPatch(row: Pick<DevicePathRow, 'kind' | 'id'>, path: string | null): { projects: Record<string, string | null> } | { repos: Record<string, string | null> } {
  return row.kind === 'repo' ? { repos: { [row.id]: path } } : { projects: { [row.id]: path } };
}

export function mappedDirectories(projects: readonly Project[], repos: readonly ProjectRepo[], mapping: DeviceMapping): { label: string; path: string }[] {
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const out: { label: string; path: string }[] = [];
  const add = (label: string, path: string) => {
    if (path && !out.some((d) => d.path === path)) out.push({ label, path });
  };
  for (const [repoId, path] of Object.entries(mapping.repos ?? {})) {
    const repo = repos.find((r) => r.id === repoId);
    add(repo ? `${projectName(repo.projectId)} / ${repo.name}` : repoId, path);
  }
  for (const [projectId, path] of Object.entries(mapping.projects)) add(projectName(projectId), path);
  return out;
}
