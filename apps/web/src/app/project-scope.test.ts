import { describe, expect, it } from 'vitest';
import { projectScopeState } from './project-scope';

describe('PLQ-609: project scope of a list', () => {
  it('the current project: strict for runs, with project-less items for definitions', () => {
    const s = projectScopeState('p1', 'current');
    expect(s.scope).toBe('current');
    expect(s.query).toBe('p1');
    expect(s.matches('p1')).toBe(true);
    expect(s.matches('p2')).toBe(false);
    expect(s.matches(null)).toBe(false);
    expect(s.matches(undefined, { withUnscoped: true })).toBe(true);
    expect(s.matches('p2', { withUnscoped: true })).toBe(false);
  });

  it('"All projects" shows everything and sends no filter', () => {
    const s = projectScopeState('p1', 'all');
    expect(s.query).toBeUndefined();
    expect([s.matches('p1'), s.matches('p2'), s.matches(null)]).toEqual([true, true, true]);
  });

  it('"No project" shows only items without a project', () => {
    const s = projectScopeState('p1', 'none');
    expect(s.query).toBe('none');
    expect([s.matches('p1'), s.matches(null), s.matches(null, { withUnscoped: true })]).toEqual([false, true, true]);
  });

  it('without a top bar project "current" means all projects', () => {
    const s = projectScopeState(null, 'current');
    expect(s.scope).toBe('all');
    expect(s.query).toBeUndefined();
    expect(s.matches('p2')).toBe(true);
  });
});
