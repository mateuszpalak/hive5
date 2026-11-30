import { describe, expect, it } from 'vitest';
import type { ProjectRepo } from '@hive/contracts';
import { createRepoBody, EMPTY_REPO_DRAFT, nameFromSource, repoDraftErrors, repoDraftOf, repoSummary, updateRepoBody } from './project-repos';

const repo = (over: Partial<ProjectRepo> = {}): ProjectRepo => ({
  id: 'r1',
  orgId: 'o',
  projectId: 'p',
  slug: 'payments',
  name: 'payments',
  role: 'service',
  description: 'Płatności',
  sourceKind: 'github',
  source: 'acme/payments',
  githubRepo: 'acme/payments',
  defaultBranch: null,
  primary: true,
  position: 0,
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('project repositories form (PLQ-451)', () => {
  it('derives the name from the source', () => {
    expect(nameFromSource('acme/payments')).toBe('payments');
    expect(nameFromSource('https://github.com/acme/orders.git')).toBe('orders');
    expect(nameFromSource('git@host:team/web.git')).toBe('web');
    expect(nameFromSource('/srv/repos/gateway/')).toBe('gateway');
  });

  it('validates the source by kind and the optional GitHub name', () => {
    expect(repoDraftErrors(EMPTY_REPO_DRAFT)).toMatchObject({ name: expect.any(String), source: expect.any(String) });
    expect(repoDraftErrors({ ...EMPTY_REPO_DRAFT, name: 'a', source: 'not a repo' })).toHaveProperty('source');
    expect(repoDraftErrors({ ...EMPTY_REPO_DRAFT, name: 'a', source: 'acme/a' })).toEqual({});
    expect(repoDraftErrors({ ...EMPTY_REPO_DRAFT, name: 'a', sourceKind: 'url', source: 'ftp://x/y' })).toHaveProperty('source');
    expect(repoDraftErrors({ ...EMPTY_REPO_DRAFT, name: 'a', sourceKind: 'url', source: 'https://git.example.com/a.git', githubRepo: 'bad' })).toHaveProperty('githubRepo');
    expect(repoDraftErrors({ ...EMPTY_REPO_DRAFT, name: 'a', slug: 'Bad Slug', source: 'acme/a' })).toHaveProperty('slug');
  });

  it('creates with trimmed values and leaves empty optional fields out', () => {
    expect(createRepoBody({ ...EMPTY_REPO_DRAFT, name: ' payments ', source: ' acme/payments ', githubRepo: 'ignored/for-github' })).toEqual({
      name: 'payments',
      role: 'other',
      description: '',
      sourceKind: 'github',
      source: 'acme/payments',
    });
    expect(createRepoBody({ ...EMPTY_REPO_DRAFT, name: 'w', sourceKind: 'url', source: 'https://git.example.com/w.git', githubRepo: 'acme/w', defaultBranch: 'main', slug: 'web' })).toEqual({
      name: 'w',
      slug: 'web',
      role: 'other',
      description: '',
      sourceKind: 'url',
      source: 'https://git.example.com/w.git',
      githubRepo: 'acme/w',
      defaultBranch: 'main',
    });
  });

  it('patches only what changed ("" clears the branch)', () => {
    const r = repo({ defaultBranch: 'main' });
    const d = repoDraftOf(r);
    expect(updateRepoBody(r, d)).toEqual({});
    expect(updateRepoBody(r, { ...d, role: 'frontend', defaultBranch: '', description: 'Web' })).toEqual({ role: 'frontend', defaultBranch: '', description: 'Web' });
  });

  it('summarises the source, a different GitHub name and the branch', () => {
    expect(repoSummary(repo())).toBe('GitHub: acme/payments');
    expect(repoSummary(repo({ sourceKind: 'path', source: '/srv/p', githubRepo: 'acme/p', defaultBranch: 'dev' }))).toBe('/srv/p · GitHub: acme/p · gałąź dev');
    expect(repoSummary(repo({ sourceKind: 'url', source: 'https://github.com/acme/p.git', githubRepo: 'acme/p' }))).toBe('https://github.com/acme/p.git');
  });

  it('PLQ-457: the Sentry project of a repository (optional, validated, "" clears it)', () => {
    // a server from before PLQ-457 sends no sentryProject
    const old = repo();
    delete (old as Partial<ProjectRepo>).sentryProject;
    expect(repoDraftOf(old).sentryProject).toBe('');
    expect(repoDraftErrors({ ...EMPTY_REPO_DRAFT, name: 'a', source: 'acme/a', sentryProject: 'bad slug' })).toHaveProperty('sentryProject');
    expect(createRepoBody({ ...EMPTY_REPO_DRAFT, name: 'a', source: 'acme/a', sentryProject: ' payments-api ' })).toMatchObject({ sentryProject: 'payments-api' });
    expect(createRepoBody({ ...EMPTY_REPO_DRAFT, name: 'a', source: 'acme/a' })).not.toHaveProperty('sentryProject');
    const r = repo({ sentryProject: 'payments-api' });
    expect(updateRepoBody(r, repoDraftOf(r))).toEqual({});
    expect(updateRepoBody(r, { ...repoDraftOf(r), sentryProject: '' })).toEqual({ sentryProject: '' });
    expect(repoSummary(r)).toBe('GitHub: acme/payments · Sentry: payments-api');
  });
});
