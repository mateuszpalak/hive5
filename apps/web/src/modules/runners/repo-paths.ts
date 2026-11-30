import type { Project, ProjectRepo } from '@hive/contracts';

/**
 * PLQ-455 (D36): which local paths „To urządzenie” asks for. A device maps a path per project
 * repository (`runner.json` `repos`); the old per-project path stays as the fallback of the
 * project's primary repository. A project without repositories, a server without
 * `device-repo-paths` or a daemon before PLQ-455 (no `repos` in its runner info) keep the old
 * per-project row.
 */

export interface DeviceMapping {
  projects: Record<string, string>;
  /** absent on a daemon before PLQ-455 */
  repos?: Record<string, string> | undefined;
}

export interface DevicePathRow {
  /** `project:<id>` or `repo:<id>` (unique on the page) */
  key: string;
  kind: 'project' | 'repo';
  /** project id or repository id: the key in `runner.configure {projects | repos}` */
  id: string;
  label: string;
  /** GitHub owner/name or the repository slug */
  detail: string | null;
  primary: boolean;
  /** the path stored for this row ('' = none) */
  path: string;
  /** primary repository without its own path: the project path it falls back to */
  fallback: string | null;
}

export interface DevicePathGroup {
  project: Project;
  rows: DevicePathRow[];
}

/** `repos` null = per-repository paths are not available (old server or old daemon). */
export function devicePathGroups(projects: readonly Project[], repos: readonly ProjectRepo[] | null, mapping: DeviceMapping): DevicePathGroup[] {
  const perRepo = repos !== null && mapping.repos !== undefined;
  return projects.map((project) => {
    const own = perRepo ? repos.filter((r) => r.projectId === project.id).sort((a, b) => Number(b.primary) - Number(a.primary) || a.position - b.position) : [];
    const projectPath = mapping.projects[project.id] ?? '';
    if (!own.length) {
      return {
        project,
        rows: [{ key: `project:${project.id}`, kind: 'project', id: project.id, label: project.name, detail: project.settings.githubRepo ?? null, primary: false, path: projectPath, fallback: null }],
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
        };
      }),
    };
  });
}

/** `runner.configure` patch that stores (or, with null, removes) one row's path. */
export function pathPatch(row: Pick<DevicePathRow, 'kind' | 'id'>, path: string | null): { projects: Record<string, string | null> } | { repos: Record<string, string | null> } {
  return row.kind === 'repo' ? { repos: { [row.id]: path } } : { projects: { [row.id]: path } };
}

/** Mapped local directories for „Nowy terminal”: every stored path once, named after its project / repository. */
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
