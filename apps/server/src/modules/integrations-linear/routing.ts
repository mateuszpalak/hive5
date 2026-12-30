import { LINEAR_NO_PROJECT, type Id, type ProjectRepo, type ProjectSettings } from '@hive/contracts';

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

export interface RoutingFields {
  projectRefs: string[];
  mappedProjectRefs?: string[];
  fallbackProjectRefs?: string[];
  teamId: string | null;
  teamKey: string | null;
  linearProjectId: string | null;
}

export type RoutingSettings = Record<string, unknown>;

export interface IssueTarget {
  projectId: Id;
  boardId: Id | null;
  via: 'mapping' | 'linear_project' | 'board_team' | 'project_team' | 'fallback' | 'only_project';
}

const norm = (s: string) => s.trim().toLowerCase();

export function splitRefs(fields: RoutingFields, settings: RoutingSettings): { mapped: string[]; fallback: string[] } {
  if (fields.mappedProjectRefs) return { mapped: fields.mappedProjectRefs, fallback: fields.fallbackProjectRefs ?? [] };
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

export function teamMatches(linearTeam: string | null, fields: Pick<RoutingFields, 'teamId' | 'teamKey'>): boolean {
  if (!linearTeam) return false;
  const t = norm(linearTeam);
  return (!!fields.teamId && norm(fields.teamId) === t) || (!!fields.teamKey && norm(fields.teamKey) === t);
}

export function chosenLinearProjects(settings: ProjectSettings): string[] {
  const ids: unknown = settings.linearProjectIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id !== '') : [];
}

const choosesProject = (settings: ProjectSettings, linearProjectId: string | null) => chosenLinearProjects(settings).includes(linearProjectId ?? LINEAR_NO_PROJECT);

const showsProject = (settings: ProjectSettings, linearProjectId: string | null) => chosenLinearProjects(settings).length === 0 || choosesProject(settings, linearProjectId);

export function hiddenInProject(projectId: Id, linearProjectId: string | null | undefined, projects: readonly RoutingProject[]): boolean {
  if (linearProjectId === undefined) return false;
  const own = projects.find((p) => p.id === projectId);
  if (!own || showsProject(own.settings, linearProjectId)) return false;
  return !projects.some((p) => p.id !== projectId && choosesProject(p.settings, linearProjectId));
}

export function routeIssue(fields: RoutingFields, settings: RoutingSettings, allProjects: RoutingProject[], boards: RoutingBoard[]): IssueTarget | null {
  const projects = allProjects.filter((p) => showsProject(p.settings ?? {}, fields.linearProjectId));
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

  const chosenBy = projects.find((p) => choosesProject(p.settings ?? {}, fields.linearProjectId));
  if (chosenBy) return { projectId: chosenBy.id, boardId: teamBoardOf(chosenBy.id), via: 'linear_project' };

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
  return allProjects.length === 1 && projects.length === 1 ? { projectId: projects[0]!.id, boardId: teamBoardOf(projects[0]!.id), via: 'only_project' } : null;
}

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
