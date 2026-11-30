import type { Id, ProjectRepo } from './domain.ts';

/**
 * PLQ-453 (D36): repository routing. An agent never guesses the repository it works in. Order:
 * 1. the run's repository (`context.repoId`, e.g. "Assign a task" with a repository chosen),
 * 2. the task's repository (`Task.repoId`),
 * 3. the board's default repository, when the board has exactly one,
 * 4. the project's only repository.
 * Anything else is ambiguous: the UI asks for a choice before the start, a start without a UI asks
 * a person with a decision request before the worktree is created.
 *
 * Ids that are not repositories of the project (deleted, another project) are ignored.
 */
export type RepoRouteVia = 'run' | 'task' | 'board' | 'only';

export type RepoRoute =
  | { kind: 'resolved'; repo: ProjectRepo; via: RepoRouteVia }
  /** the project has no repositories: no worktree (or the legacy project settings) */
  | { kind: 'none' }
  /** a person must choose; `candidates` = the board's defaults when there are several, else every repository */
  | { kind: 'ambiguous'; candidates: ProjectRepo[] };

export interface RepoRouteInput {
  /** the project's repositories (`IdentityService.listProjectRepos`, primary first) */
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

/** One line per repository for prompts and decision cards: `slug` (role) name: description, branch. */
export function repoMapLine(repo: Pick<ProjectRepo, 'slug' | 'name' | 'role' | 'description' | 'githubRepo' | 'defaultBranch'>): string {
  const where = repo.githubRepo ? `, GitHub ${repo.githubRepo}` : '';
  const branch = repo.defaultBranch ? `, branch ${repo.defaultBranch}` : '';
  const desc = repo.description.trim().replace(/\s+/g, ' ');
  return `\`${repo.slug}\` (${repo.role}) ${repo.name}${where}${branch}${desc ? `: ${desc.slice(0, 300)}` : ''}`;
}
