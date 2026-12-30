import { describe, expect, it } from 'vitest';
import { hiddenInProject, repoForRefs, routeIssue, splitRefs, teamMatches, type RoutingBoard, type RoutingFields, type RoutingProject } from './routing.ts';

const TEAM = '9d2f0a54-2222-4c1c-9a7e-1234567890ab';

const projects: RoutingProject[] = [
  { id: 'p-web', slug: 'web', settings: {} },
  { id: 'p-plat', slug: 'platforma', settings: { linearProjectId: 'lp-plat' } },
  { id: 'p-ops', slug: 'ops', settings: { linearTeamId: 'OPS' } },
];
const board = (id: string, projectId: string, linearTeam: string | null, slug = id): RoutingBoard => ({ id, projectId, slug, name: slug, linearTeam });

const fields = (over: Partial<RoutingFields> = {}): RoutingFields => ({
  projectRefs: [],
  mappedProjectRefs: [],
  fallbackProjectRefs: [],
  teamId: TEAM,
  teamKey: 'ENG',
  linearProjectId: null,
  ...over,
});

describe('linear routing (PLQ-456, D36)', () => {
  it('matches a board team by key or id, case-insensitively', () => {
    expect(teamMatches('eng', { teamId: null, teamKey: 'ENG' })).toBe(true);
    expect(teamMatches(TEAM.toUpperCase(), { teamId: TEAM, teamKey: null })).toBe(true);
    expect(teamMatches('PAY', { teamId: TEAM, teamKey: 'ENG' })).toBe(false);
    expect(teamMatches(null, { teamId: TEAM, teamKey: 'ENG' })).toBe(false);
  });

  it('sends an issue to the board linked to its team', () => {
    const boards = [board('b-web-main', 'p-web', null), board('b-web-eng', 'p-web', 'ENG')];
    expect(routeIssue(fields(), {}, projects, boards)).toEqual({ projectId: 'p-web', boardId: 'b-web-eng', via: 'board_team' });
  });

  it('lets the Linear project, then a label mapping decide when a team serves several projects', () => {
    const boards = [board('b-web', 'p-web', 'ENG'), board('b-plat', 'p-plat', 'eng')];
    expect(routeIssue(fields(), {}, projects, boards)).toBeNull();
    expect(routeIssue(fields({ linearProjectId: 'lp-plat' }), {}, projects, boards)).toEqual({ projectId: 'p-plat', boardId: 'b-plat', via: 'linear_project' });
    expect(routeIssue(fields({ linearProjectId: 'lp-plat', mappedProjectRefs: ['web'] }), {}, projects, boards)).toEqual({ projectId: 'p-web', boardId: 'b-web', via: 'mapping' });
    expect(routeIssue(fields({ fallbackProjectRefs: ['platforma'] }), {}, projects, boards)).toEqual({ projectId: 'p-plat', boardId: 'b-plat', via: 'fallback' });
  });

  it('accepts slug/board in mappings (slug, id or name of the board)', () => {
    const boards = [board('b-main', 'p-plat', null, 'glowna'), { ...board('b-pay', 'p-plat', null, 'platnosci'), name: 'Płatności' }];
    expect(routeIssue(fields({ mappedProjectRefs: ['platforma/platnosci'] }), {}, projects, boards)).toMatchObject({ projectId: 'p-plat', boardId: 'b-pay' });
    expect(routeIssue(fields({ mappedProjectRefs: ['platforma/płatności'] }), {}, projects, boards)).toMatchObject({ boardId: 'b-pay' });
    expect(routeIssue(fields({ mappedProjectRefs: ['platforma/nie-ma'] }), {}, projects, boards)).toMatchObject({ projectId: 'p-plat', boardId: null });
    expect(routeIssue(fields({ mappedProjectRefs: ['nie-ma'], fallbackProjectRefs: ['web'] }), {}, projects, boards)).toMatchObject({ projectId: 'p-web', via: 'fallback' });
  });

  it('keeps the settings team (before D36) only while no board is linked to the team', () => {
    const f = fields({ teamId: 'x', teamKey: 'OPS' });
    expect(routeIssue(f, {}, projects, [])).toEqual({ projectId: 'p-ops', boardId: null, via: 'project_team' });
    expect(routeIssue(f, {}, projects, [board('b-web-ops', 'p-web', 'OPS')])).toEqual({ projectId: 'p-web', boardId: 'b-web-ops', via: 'board_team' });
  });

  it('ignores boards of archived (unlisted) projects and falls back to the only project', () => {
    const only = [projects[0]!];
    expect(routeIssue(fields(), {}, only, [board('b-x', 'p-gone', 'ENG')])).toEqual({ projectId: 'p-web', boardId: null, via: 'only_project' });
  });

  it('splits references of a plugin that sends one list using the settings', () => {
    const legacy = { projectRefs: ['web', 'api', 'ops'], teamId: null, teamKey: null, linearProjectId: null };
    expect(splitRefs(legacy, { projectMapping: 'Website => web, * => api', defaultProject: 'ops' })).toEqual({ mapped: ['web'], fallback: ['api', 'ops'] });
    expect(splitRefs({ ...legacy, mappedProjectRefs: ['a'], fallbackProjectRefs: ['b'] }, {})).toEqual({ mapped: ['a'], fallback: ['b'] });
    const boards = [board('b-plat', 'p-plat', 'ENG')];
    expect(routeIssue({ projectRefs: ['web'], teamId: TEAM, teamKey: 'ENG', linearProjectId: null }, { defaultProject: 'web' }, projects, boards)).toMatchObject({
      projectId: 'p-plat',
      via: 'board_team',
    });
  });

  it('picks a repository only when the label refs name exactly one', () => {
    const repos = [
      { id: 'r-api', slug: 'api', name: 'API', githubRepo: 'acme/api' },
      { id: 'r-web', slug: 'web', name: 'Web', githubRepo: null },
    ];
    expect(repoForRefs(['API'], repos)).toBe('r-api');
    expect(repoForRefs(['acme/api', 'api'], repos)).toBe('r-api');
    expect(repoForRefs(['api', 'web'], repos)).toBeNull();
    expect(repoForRefs(['nie-ma'], repos)).toBeNull();
    expect(repoForRefs(undefined, repos)).toBeNull();
  });
});

describe('chosen Linear projects (PLQ-989, D234)', () => {
  const web: RoutingProject = { id: 'p-web', slug: 'web', settings: { linearProjectIds: ['lp-a', 'none'] } };
  const app: RoutingProject = { id: 'p-app', slug: 'app', settings: {} };

  it('a project takes only what it chose, also as the only project, the default or a mapping', () => {
    expect(routeIssue(fields({ linearProjectId: 'lp-a' }), {}, [web], [])).toMatchObject({ projectId: 'p-web', via: 'linear_project' });
    expect(routeIssue(fields(), {}, [web], [])).toMatchObject({ projectId: 'p-web' });
    expect(routeIssue(fields({ linearProjectId: 'lp-b' }), {}, [web], [])).toBeNull();
    expect(routeIssue(fields({ linearProjectId: 'lp-b', mappedProjectRefs: ['web'], fallbackProjectRefs: ['web'] }), {}, [web], [board('b', 'p-web', 'ENG')])).toBeNull();
  });

  it('does not send the rest to another project only because it is the last one left', () => {
    expect(routeIssue(fields({ linearProjectId: 'lp-b' }), {}, [web, app], [])).toBeNull();
    expect(routeIssue(fields({ linearProjectId: 'lp-b', fallbackProjectRefs: ['app'] }), {}, [web, app], [])).toMatchObject({ projectId: 'p-app' });
  });

  it('hides a task of another Linear project, but not one that would then be nowhere', () => {
    expect(hiddenInProject('p-web', 'lp-b', [web, app])).toBe(true);
    expect(hiddenInProject('p-web', 'lp-a', [web, app])).toBe(false);
    expect(hiddenInProject('p-web', undefined, [web, app])).toBe(false);
    expect(hiddenInProject('p-app', 'lp-b', [web, app])).toBe(false);
    expect(hiddenInProject('p-web', 'lp-b', [web, { ...app, settings: { linearProjectIds: ['lp-b'] } }])).toBe(false);
  });
});
