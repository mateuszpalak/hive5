import { describe, expect, it } from 'vitest';
import { dashboardTab } from './tab';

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
