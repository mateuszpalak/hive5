import { describe, expect, it } from 'vitest';
import { dashboardTab } from './tab';
import { openTaskCount } from './views';

describe('Dashboard view from the URL (D59)', () => {
  it('opens the Overview by default and the Inbox only from ?tab=inbox', () => {
    expect(dashboardTab(undefined, true)).toBe('overview');
    expect(dashboardTab('overview', true)).toBe('overview');
    expect(dashboardTab('inbox', true)).toBe('inbox');
    expect(dashboardTab('nope', true)).toBe('overview');
  });

  it('has only the Overview while the Inbox preview is off', () => {
    expect(dashboardTab('inbox', false)).toBe('overview');
  });

  it('opens Needs you from ?tab=needs, with or without the Inbox preview (PLQ-719)', () => {
    expect(dashboardTab('needs', true)).toBe('needs');
    expect(dashboardTab('needs', false)).toBe('needs');
  });
});

describe('My tasks count on Home (PLQ-719)', () => {
  it('counts my open tasks and leaves out done ones', () => {
    const data = { counters: { tasks: { columns: [], mine: { todo: 2, in_progress: 1, done: 7 }, team: {} } } };
    expect(openTaskCount(data as never)).toBe(3);
  });

  it('has no count when the tasks module reports nothing', () => {
    expect(openTaskCount({ counters: { tasks: null } } as never)).toBeNull();
    expect(openTaskCount(undefined)).toBeNull();
  });
});
