import type { Id, ProjectRepo, ProjectSettings } from '@hive/contracts';

/**
 * PLQ-456 (D36): where a Linear issue lands. A Linear team = a Hive5 board, a Linear project = a
 * Hive5 project; one Linear team may serve several Hive5 projects, and then the Linear project or
 * a label decides. Pure functions (no I/O) so the order is testable on its own.
 */

export interface RoutingProject {
  id: Id;
  slug: string;
  settings: ProjectSettings;
}

export interface RoutingBoard {
  id: Id;
  projectId: Id;
  slug: string;
  name: string;
  linearTeam: string | null;
}

/** The parts of the plugin's task fields routing reads (older plugin versions lack the optional ones). */
export interface RoutingFields {
  /** every candidate reference, mapped ones first, then `*` and defaultProject (all plugin versions) */
  projectRefs: string[];
  /** PLQ-456 plugin ≥ 1.3.0: references from the Linear project, label or team mapping only */
  mappedProjectRefs?: string[];
  /** PLQ-456 plugin ≥ 1.3.0: `*` mapping and defaultProject */
  fallbackProjectRefs?: string[];
  teamId: string | null;
  teamKey: string | null;
  linearProjectId: string | null;
}

/** plugin settings routing reads (raw: the plugin version decides their shape) */
export type RoutingSettings = Record<string, unknown>;

export interface IssueTarget {
  projectId: Id;
  /** null = the project's default board */
  boardId: Id | null;
  /** which rule decided (activity, tests) */
  via: 'mapping' | 'linear_project' | 'board_team' | 'project_team' | 'fallback' | 'only_project';
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Split the plugin's references into mapped and fallback ones. Plugin versions before 1.3.0 send
 * one list ending with the `*` mapping and defaultProject; those are recognised from the settings
 * so a board linked to the issue's team wins over the fallback, as with 1.3.0.
 */
export function splitRefs(fields: RoutingFields, settings: RoutingSettings): { mapped: string[]; fallback: string[] } {
  if (fields.mappedProjectRefs) return { mapped: fields.mappedProjectRefs, fallback: fields.fallbackProjectRefs ?? [] };
  // the `*` pair parses as "" => …; it is written "* => slug", so look for it textually
  const fallback: string[] = [];
  if (typeof settings.projectMapping === 'string') {
    for (const raw of settings.projectMapping.split(/[\n,;]+/)) {
      const m = /^\s*\*\s*(?:=>|->|=|:)\s*(.+?)\s*$/.exec(raw);
      if (m && !fallback.includes(m[1]!)) fallback.push(m[1]!);
    }
  }
  const def = typeof settings.defaultProject === 'string' ? settings.defaultProject.trim() : '';
  if (def && !fallback.includes(def)) fallback.push(def);
  const mapped = fields.projectRefs.filter((r) => !fallback.includes(r));
  return { mapped, fallback: fields.projectRefs.filter((r) => fallback.includes(r)) };
}

/** Does a board's Linear team (key or id) name the issue's team? */
export function teamMatches(linearTeam: string | null, fields: Pick<RoutingFields, 'teamId' | 'teamKey'>): boolean {
  if (!linearTeam) return false;
  const t = norm(linearTeam);
  return (!!fields.teamId && norm(fields.teamId) === t) || (!!fields.teamKey && norm(fields.teamKey) === t);
}

/**
 * Order (D36):
 * 1. the plugin's mapping (Linear project, then label, then team → `slug` or `slug/board`);
 * 2. a project whose settings name the issue's Linear project (`linearProjectId`);
 * 3. boards linked to the issue's Linear team, when they all belong to one project;
 * 4. a project whose settings name the team (`linearTeamId`, before D36), only when no board is
 *    linked to the team;
 * 5. the `*` mapping and defaultProject;
 * 6. the organization's only project.
 * A team linked to boards of several projects with nothing else deciding → null (not guessed).
 * Inside the chosen project the issue goes to the named board, else the board linked to its team,
 * else the default board.
 */
export function routeIssue(fields: RoutingFields, settings: RoutingSettings, projects: RoutingProject[], boards: RoutingBoard[]): IssueTarget | null {
  const live = new Set(projects.map((p) => p.id));
  const teamBoards = boards.filter((b) => live.has(b.projectId) && teamMatches(b.linearTeam, fields));
  const teamBoardOf = (projectId: Id) => teamBoards.find((b) => b.projectId === projectId)?.id ?? null;
  const findProject = (ref: string) => projects.find((p) => p.id === ref || p.slug === norm(ref)) ?? null;

  const byRef = (ref: string, via: IssueTarget['via']): IssueTarget | null => {
    const slash = ref.indexOf('/');
    const projectRef = slash >= 0 ? ref.slice(0, slash) : ref;
    const boardRef = slash >= 0 ? norm(ref.slice(slash + 1)) : '';
    const project = findProject(projectRef);
    if (!project) return null;
    const named = boardRef ? boards.find((b) => b.projectId === project.id && (b.id === boardRef || b.slug === boardRef || norm(b.name) === boardRef)) : undefined;
    return { projectId: project.id, boardId: named?.id ?? teamBoardOf(project.id), via };
  };

  const { mapped, fallback } = splitRefs(fields, settings);
  for (const ref of mapped) {
    const hit = byRef(ref, 'mapping');
    if (hit) return hit;
  }

  if (fields.linearProjectId) {
    const p = projects.find((x) => x.settings?.linearProjectId === fields.linearProjectId);
    if (p) return { projectId: p.id, boardId: teamBoardOf(p.id), via: 'linear_project' };
  }

  const teamProjects = [...new Set(teamBoards.map((b) => b.projectId))];
  if (teamProjects.length === 1) return { projectId: teamProjects[0]!, boardId: teamBoards[0]!.id, via: 'board_team' };

  if (teamProjects.length === 0) {
    const byTeam = projects.find((x) => {
      const t = x.settings?.linearTeamId;
      return typeof t === 'string' && teamMatches(t, fields);
    });
    if (byTeam) return { projectId: byTeam.id, boardId: null, via: 'project_team' };
  }

  for (const ref of fallback) {
    const hit = byRef(ref, 'fallback');
    if (hit) return hit;
  }

  if (teamProjects.length > 1) return null;
  return projects.length === 1 ? { projectId: projects[0]!.id, boardId: teamBoardOf(projects[0]!.id), via: 'only_project' } : null;
}

/**
 * PLQ-456: repository of a new Linear task from the plugin's label mapping (`repoMapping`).
 * References name a repository of the task's project by slug, id, name or GitHub owner/name.
 * Several different repositories → null: the agent asks a person before it starts (D36).
 */
export function repoForRefs(refs: readonly string[] | undefined, repos: readonly Pick<ProjectRepo, 'id' | 'slug' | 'name' | 'githubRepo'>[]): Id | null {
  if (!refs?.length || !repos.length) return null;
  const hits = new Set<Id>();
  for (const ref of refs) {
    const r = norm(ref);
    const repo = repos.find((x) => x.id === ref || norm(x.slug) === r || norm(x.name) === r || (!!x.githubRepo && norm(x.githubRepo) === r));
    if (repo) hits.add(repo.id);
  }
  return hits.size === 1 ? [...hits][0]! : null;
}
