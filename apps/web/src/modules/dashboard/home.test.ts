import { describe, expect, it } from 'vitest';
import { DASHBOARD_WIDGETS } from '@hive/contracts';
import { homeLayout } from './home-layout';
import { dayPart } from './HomeGreeting';
import { recapRows, type RecapGroup } from './recap';

describe('Home layout (PLQ-974)', () => {
  it('is one column in the saved order, with the composer on top', () => {
    expect(homeLayout(['decisions', 'usage', 'ask', 'agents'])).toEqual({ top: ['ask'], main: ['decisions', 'usage', 'agents'] });
  });

  it('starts with what waits, then who works, and folds the rest below', () => {
    expect(DASHBOARD_WIDGETS.map((w) => w.id)).toEqual(['ask', 'decisions', 'agents', 'reminders', 'recap', 'counters', 'activity', 'usage', 'limits']);
  });
});

describe('greeting', () => {
  it('follows the time of day', () => {
    expect(dayPart(new Date(2026, 11, 14, 8))).toBe('morning');
    expect(dayPart(new Date(2026, 11, 14, 13))).toBe('afternoon');
    expect(dayPart(new Date(2026, 11, 14, 20))).toBe('evening');
    expect(dayPart(new Date(2026, 11, 14, 2))).toBe('evening');
  });
});

describe('Since you left rows', () => {
  it('flattens the groups newest first and keeps each row group', () => {
    const groups: RecapGroup[] = [
      { id: 'failed', label: 'F', tone: 'danger', total: 1, events: 1, items: [{ key: 'a', title: 'A', link: '/a', at: '2026-12-14T08:00:00Z', count: 1 }] },
      { id: 'done', label: 'D', tone: 'success', total: 1, events: 1, items: [{ key: 'b', title: 'B', link: '/b', at: '2026-12-14T09:00:00Z', count: 2 }] },
    ];
    expect(recapRows(groups).map((r) => `${r.group}:${r.key}`)).toEqual(['done:b', 'failed:a']);
  });
});
