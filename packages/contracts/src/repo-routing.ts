import type { Id } from './primitives.ts';
import type { ProjectRepo } from './projects.ts';

export type RepoRouteVia = 'run' | 'task' | 'board' | 'only';

export type RepoRoute = { kind: 'resolved'; repo: ProjectRepo; via: RepoRouteVia } | { kind: 'none' } | { kind: 'ambiguous'; candidates: ProjectRepo[] };

export interface RepoRouteInput {
  repos: readonly ProjectRepo[];
  runRepoId?: Id | null | undefined;
  taskRepoId?: Id | null | undefined;
  boardDefaultRepoIds?: readonly Id[] | null | undefined;
}

export function resolveRepoRoute(input: RepoRouteInput): RepoRoute {
  const byId = new Map(input.repos.map((r) => [r.id, r]));
  const run = input.runRepoId ? byId.get(input.runRepoId) : undefined;
  if (run) return { kind: 'resolved', repo: run, via: 'run' };
  const task = input.taskRepoId ? byId.get(input.taskRepoId) : undefined;
  if (task) return { kind: 'resolved', repo: task, via: 'task' };
  const boardDefaults = [...new Set(input.boardDefaultRepoIds ?? [])].map((id) => byId.get(id)).filter((r): r is ProjectRepo => Boolean(r));
  if (boardDefaults.length === 1) return { kind: 'resolved', repo: boardDefaults[0]!, via: 'board' };
  if (input.repos.length === 0) return { kind: 'none' };
  if (input.repos.length === 1) return { kind: 'resolved', repo: input.repos[0]!, via: 'only' };
  return { kind: 'ambiguous', candidates: boardDefaults.length > 1 ? boardDefaults : [...input.repos] };
}

export function repoMapLine(repo: Pick<ProjectRepo, 'slug' | 'name' | 'role' | 'description' | 'githubRepo' | 'defaultBranch'>): string {
  const where = repo.githubRepo ? `, GitHub ${repo.githubRepo}` : '';
  const branch = repo.defaultBranch ? `, branch ${repo.defaultBranch}` : '';
  const desc = repo.description.trim().replace(/\s+/g, ' ');
  return `\`${repo.slug}\` (${repo.role}) ${repo.name}${where}${branch}${desc ? `: ${desc.slice(0, 300)}` : ''}`;
}
