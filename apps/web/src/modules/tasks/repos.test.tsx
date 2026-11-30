import { describe, expect, it } from 'vitest';
import type { ProjectRepo, TaskActivity } from '@hive/contracts';
import { activityText } from './format';
import { toggleRepo } from './logic';
import { repoOptionLabel, taskRepoRoute } from './repos';

const repo = (id: string, primary = false): ProjectRepo =>
  ({
    id,
    orgId: 'o',
    projectId: 'p',
    slug: id,
    name: id,
    role: 'service',
    description: '',
    sourceKind: 'github',
    source: `a/${id}`,
    githubRepo: `a/${id}`,
    defaultBranch: null,
    primary,
    position: 0,
    createdAt: '',
    updatedAt: '',
  }) as ProjectRepo;

describe('task repositories (PLQ-453)', () => {
  const repos = [repo('gateway', true), repo('payments')];

  it('needs a choice only when nothing points at one repository', () => {
    expect(taskRepoRoute(repos, { repoId: null }, { defaultRepoIds: [] }).kind).toBe('ambiguous');
    expect(taskRepoRoute(repos, { repoId: 'payments' }, null)).toMatchObject({ kind: 'resolved', via: 'task' });
    expect(taskRepoRoute(repos, { repoId: null }, { defaultRepoIds: ['gateway'] })).toMatchObject({ kind: 'resolved', via: 'board' });
    expect(taskRepoRoute([repos[1]!], { repoId: null }, null)).toMatchObject({ kind: 'resolved', via: 'only' });
  });

  it('toggles board default repositories and labels options', () => {
    expect(toggleRepo(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleRepo(['a', 'b'], 'a')).toEqual(['b']);
    expect(repoOptionLabel({ name: 'Bramka', slug: 'gateway', primary: true })).toBe('Bramka (gateway) · główne');
    expect(repoOptionLabel({ name: 'web', slug: 'web', primary: false })).toBe('web');
  });

  it('describes repository changes in the activity', () => {
    const a = (data: Record<string, unknown>) => ({ id: '1', taskId: 't', actor: { kind: 'system' }, kind: 'repo_changed', data, createdAt: '' }) as TaskActivity;
    expect(activityText(a({ to: 'x', toName: 'payments' }), () => '')).toBe('ustawił(a) repozytorium „payments”');
    expect(activityText(a({ from: 'x', fromName: 'payments', to: null }), () => '')).toBe('usunął(-ęła) repozytorium „payments”');
  });
});
