import { describe, expect, it } from 'vitest';
import type { ProjectRepo } from './domain.ts';
import { repoMapLine, resolveRepoRoute } from './repo-routing.ts';

const repo = (id: string, over: Partial<ProjectRepo> = {}): ProjectRepo => ({
  id,
  orgId: 'o',
  projectId: 'p',
  slug: id,
  name: id,
  role: 'service',
  description: '',
  sourceKind: 'github',
  source: `acme/${id}`,
  githubRepo: `acme/${id}`,
  defaultBranch: null,
  primary: false,
  position: 0,
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('resolveRepoRoute (D36)', () => {
  const gw = repo('gateway', { primary: true });
  const pay = repo('payments');
  const web = repo('web');
  const repos = [gw, pay, web];

  it('follows run → task → board → only repository', () => {
    expect(resolveRepoRoute({ repos, runRepoId: 'web', taskRepoId: 'payments', boardDefaultRepoIds: ['gateway'] })).toMatchObject({ kind: 'resolved', repo: web, via: 'run' });
    expect(resolveRepoRoute({ repos, taskRepoId: 'payments', boardDefaultRepoIds: ['gateway'] })).toMatchObject({ kind: 'resolved', repo: pay, via: 'task' });
    expect(resolveRepoRoute({ repos, boardDefaultRepoIds: ['gateway'] })).toMatchObject({ kind: 'resolved', repo: gw, via: 'board' });
    expect(resolveRepoRoute({ repos: [pay] })).toMatchObject({ kind: 'resolved', repo: pay, via: 'only' });
  });

  it('never picks the primary repository by itself', () => {
    expect(resolveRepoRoute({ repos })).toEqual({ kind: 'ambiguous', candidates: repos });
    // several board defaults: the person chooses among them
    expect(resolveRepoRoute({ repos, boardDefaultRepoIds: ['web', 'payments'] })).toEqual({ kind: 'ambiguous', candidates: [web, pay] });
  });

  it('ignores ids that are not repositories of the project', () => {
    expect(resolveRepoRoute({ repos, runRepoId: 'deleted', taskRepoId: 'other-project' })).toMatchObject({ kind: 'ambiguous' });
    expect(resolveRepoRoute({ repos, boardDefaultRepoIds: ['deleted', 'web', 'web'] })).toMatchObject({ kind: 'resolved', repo: web, via: 'board' });
    expect(resolveRepoRoute({ repos: [], taskRepoId: 'gateway' })).toEqual({ kind: 'none' });
  });

  it('describes a repository in one line', () => {
    expect(repoMapLine(repo('payments', { description: 'Płatności\n kartą', defaultBranch: 'develop' }))).toBe('`payments` (service) payments, GitHub acme/payments, gałąź develop: Płatności kartą');
  });
});
