import { describe, expect, it } from 'vitest';
import type { DeployFigures, DeployNewIssues } from '@hive/contracts';
import { afterFailure, nextLookForDeploy, nextWatch, periodsOf } from './schedule.ts';
import { deployVerdict } from './verdict.ts';

const none: DeployNewIssues = { count: 0, more: false, top: [] };
const issues = (...events: number[]): DeployNewIssues => ({
  count: events.length,
  more: false,
  top: events.map((n, i) => ({ id: String(i), shortId: null, title: 'x', events: n, url: 'https://sentry.io/x' })),
});
const period = { from: '2026-12-28T00:00:00.000Z', to: '2026-12-28T05:00:00.000Z' };
const figures = ([beforeSessions, beforeErrored]: [number, number], [afterSessions, afterErrored]: [number, number], over: Partial<DeployFigures> = {}): DeployFigures => ({
  before: { ...period, sessions: beforeSessions, errored: beforeErrored },
  after: { ...period, sessions: afterSessions, errored: afterErrored },
  newIssues: none,
  otherReleases: [],
  ...over,
});

describe('the verdict after a deploy', () => {
  it.each<[string, DeployFigures, string, string | null]>([
    ['the same rate', figures([10_000, 100], [10_000, 101]), 'healthy', null],
    ['a lower rate', figures([10_000, 300], [10_000, 100]), 'healthy', null],
    ['no errors at all', figures([1_000, 0], [1_000, 0]), 'healthy', null],
    ['ten times more traffic and errors, the same rate', figures([1_000, 10], [10_000, 100]), 'healthy', null],
    ['a clearly higher rate', figures([10_000, 100], [10_000, 300]), 'regression', 'errors_rose'],
    ['fewer errors in number, a much higher rate', figures([100_000, 500], [2_000, 100]), 'regression', 'errors_rose'],
    ['errors from zero', figures([5_000, 0], [5_000, 60]), 'regression', 'errors_rose'],
    ['a frequent new error with a steady rate', figures([10_000, 100], [10_000, 100], { newIssues: issues(50) }), 'regression', 'new_error'],
    ['a rare new error', figures([10_000, 100], [10_000, 100], { newIssues: issues(3) }), 'uncertain', 'new_issues'],
    ['a new error that is rare for the traffic', figures([100_000, 100], [100_000, 100], { newIssues: issues(50) }), 'uncertain', 'new_issues'],
    ['a small but real rise', figures([100_000, 1_000], [100_000, 1_200]), 'uncertain', 'slight_rise'],
    ['too little traffic after', figures([10_000, 100], [499, 400]), 'uncertain', 'little_traffic'],
    ['too little traffic after, no errors', figures([10_000, 100], [499, 0]), 'uncertain', 'little_traffic'],
    ['nothing to compare with', figures([499, 0], [10_000, 100]), 'uncertain', 'no_comparison'],
    ['no sessions at all', figures([0, 0], [0, 0]), 'uncertain', 'no_sessions'],
    ['another release in the window, no rise', figures([10_000, 100], [10_000, 100], { otherReleases: ['v2'] }), 'uncertain', 'another_release'],
    ['another release in the window, a rise', figures([10_000, 100], [10_000, 900], { otherReleases: ['v2'] }), 'uncertain', 'another_release'],
  ])('%s', (_name, input, state, reason) => {
    expect(deployVerdict(input)).toEqual({ state, reason });
  });
});

describe('when Hive5 looks', () => {
  const at = (iso: string) => Date.parse(iso);
  const MINUTE = 60_000;

  it('compares equal periods of whole hours that do not overlap', () => {
    expect(periodsOf('2026-12-28T10:40:00.000Z', 4)).toEqual({
      before: { from: '2026-12-28T05:00:00.000Z', to: '2026-12-28T10:00:00.000Z' },
      after: { from: '2026-12-28T10:00:00.000Z', to: '2026-12-28T15:00:00.000Z' },
    });
  });

  it('looks for a deploy a bounded number of times', () => {
    const merged = '2026-12-28T10:00:00.000Z';
    let now = at(merged);
    let looks = 1;
    while (now < at(merged) + 72 * 60 * MINUTE) {
      const next = at(nextLookForDeploy(merged, now));
      expect(next - now).toBeGreaterThanOrEqual(10 * MINUTE);
      now = next;
      looks++;
    }
    expect(looks).toBeLessThanOrEqual(45);
  });

  it('ends a watch after a handful of looks, once Sentry had time to settle', () => {
    for (const hours of [1, 4, 24]) {
      const { after } = periodsOf('2026-12-28T10:00:00.000Z', hours);
      let now = at(after.from);
      let looks = 1;
      while (now < at(after.to) + 10 * MINUTE) {
        now = at(nextWatch(after, now));
        looks++;
      }
      expect(now).toBe(at(after.to) + 10 * MINUTE);
      expect(looks).toBeLessThanOrEqual(6);
    }
  });

  it('waits longer after each failure', () => {
    expect([0, 1, 2].map((n) => at(afterFailure(n, 0)) / MINUTE)).toEqual([10, 20, 40]);
  });
});
