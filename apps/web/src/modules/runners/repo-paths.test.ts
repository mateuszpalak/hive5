import { describe, expect, it } from 'vitest';
import type { Project, ProjectRepo } from '@hive/contracts';
import { devicePathGroups, mappedDirectories, pathPatch } from './repo-paths';

const project = (id: string, name: string, githubRepo?: string): Project => ({ id, name, settings: githubRepo ? { githubRepo } : {} }) as unknown as Project;
const repo = (id: string, projectId: string, over: Partial<ProjectRepo> = {}): ProjectRepo =>
  ({ id, projectId, slug: id, name: `Repo ${id}`, githubRepo: null, primary: false, position: 0, ...over }) as unknown as ProjectRepo;

const projects = [project('p1', 'Sklep', 'acme/sklep'), project('p2', 'Platforma')];
const repos = [repo('r2', 'p2', { position: 1, githubRepo: 'acme/payments' }), repo('r1', 'p2', { primary: true })];

describe('device paths per repository (PLQ-455)', () => {
  it('lists one row per repository, primary first, with the project path as its fallback', () => {
    const groups = devicePathGroups(projects, repos, { projects: { p2: '/old' }, repos: { r2: '/payments' } });
    expect(groups.map((g) => g.rows.map((r) => r.key))).toEqual([['project:p1'], ['repo:r1', 'repo:r2']]);
    const [primary, payments] = groups[1]!.rows;
    expect(primary).toMatchObject({ primary: true, path: '', fallback: '/old', detail: 'r1' });
    expect(payments).toMatchObject({ primary: false, path: '/payments', fallback: null, detail: 'acme/payments' });
    // a project without repositories keeps its project row
    expect(groups[0]!.rows[0]).toMatchObject({ kind: 'project', id: 'p1', detail: 'acme/sklep' });
  });

  it('keeps per-project rows against an older server or an older Hive5 Core', () => {
    const oldServer = devicePathGroups(projects, null, { projects: { p2: '/old' }, repos: {} });
    expect(oldServer.flatMap((g) => g.rows.map((r) => r.key))).toEqual(['project:p1', 'project:p2']);
    expect(oldServer[1]!.rows[0]!.path).toBe('/old');
    const oldCore = devicePathGroups(projects, repos, { projects: {} });
    expect(oldCore.flatMap((g) => g.rows.map((r) => r.kind))).toEqual(['project', 'project']);
  });

  it('writes repository rows to repos and project rows to projects', () => {
    expect(pathPatch({ kind: 'repo', id: 'r2' }, '/x')).toEqual({ repos: { r2: '/x' } });
    expect(pathPatch({ kind: 'project', id: 'p1' }, null)).toEqual({ projects: { p1: null } });
  });

  it('names every mapped directory once for the terminal', () => {
    expect(mappedDirectories(projects, repos, { projects: { p1: '/sklep', p2: '/payments' }, repos: { r2: '/payments' } })).toEqual([
      { label: 'Platforma / Repo r2', path: '/payments' },
      { label: 'Sklep', path: '/sklep' },
    ]);
  });
});
