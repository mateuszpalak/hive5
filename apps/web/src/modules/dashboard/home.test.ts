import { describe, expect, it } from 'vitest';
import { homeLayout } from './home-layout';
import { dayPart } from './HomeGreeting';
import { recapRows, type RecapGroup } from './recap';

describe('Home layout (PLQ-697)', () => {
  const ids = ['ask', 'decisions', 'recap', 'agents', 'usage', 'counters', 'limits', 'activity', 'reminders'] as const;

  it('puts the composer on top, decisions and news in the main column and Live, cost and limits beside it', () => {
    expect(homeLayout(ids, true)).toEqual({
      top: ['ask'],
      main: ['decisions', 'recap', 'counters', 'activity', 'reminders'],
      side: ['agents', 'usage', 'limits'],
    });
  });

  it('on a phone shows one column: Needs you, Live, then the rest', () => {
    expect(homeLayout(ids, false)).toEqual({
      top: ['ask'],
      main: ['decisions', 'agents', 'recap', 'counters', 'activity', 'reminders', 'usage', 'limits'],
      side: [],
    });
  });

  it('keeps the saved order inside a column and skips hidden widgets', () => {
    expect(homeLayout(['usage', 'activity', 'agents'], true)).toEqual({ top: [], main: ['activity'], side: ['usage', 'agents'] });
    expect(homeLayout(['usage', 'activity', 'agents'], false).main).toEqual(['activity', 'usage', 'agents']);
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
