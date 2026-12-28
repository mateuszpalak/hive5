import { describe, expect, it } from 'vitest';
import { EMPTY_USAGE_TOTALS, type UsageTotals } from '@hive/contracts';
import { coveredMs, figuresOf, listBehind, median, summarize, type LinkedRun, type TrackedPullRequest } from './figures.ts';

const at = (hour: number) => new Date(Date.UTC(2027, 0, 4, hour)).toISOString();
const HOUR = 3_600_000;
const usage = (costUsd: number, costPartial = false): UsageTotals => ({ ...EMPTY_USAGE_TOTALS, turns: 1, costUsd, costPartial });

const run = (over: Partial<LinkedRun> = {}): LinkedRun => ({
  id: crypto.randomUUID(),
  workflowName: 'Build',
  startedAt: at(1),
  link: 'created',
  readable: true,
  usedAgent: true,
  pullRequests: 1,
  usage: usage(1),
  rework: [],
  waits: [],
  ...over,
});
const pull = (runs: LinkedRun[], over: Partial<TrackedPullRequest> = {}) => ({
  id: crypto.randomUUID(),
  repo: 'acme/app',
  number: 1,
  url: null,
  state: 'merged' as const,
  checkFailed: false,
  runs,
  ...over,
  endedAt: over.endedAt ?? at(10),
});
const figures = (runs: LinkedRun[], over: Partial<TrackedPullRequest> = {}) => figuresOf(pull(runs, over), at(0));

describe('factory figures', () => {
  it('takes the median, also of an even count', () => {
    expect(median([])).toBeNull();
    expect(median([9, 1, 2])).toBe(2);
    expect(median([1, 2, 4, 100])).toBe(3);
  });

  it('counts overlapping waits once and only between start and merge', () => {
    const waits = [
      { from: at(0), to: at(2) },
      { from: at(3), to: at(5) },
      { from: at(4), to: at(6) },
      { from: at(9), to: null },
    ];
    expect(coveredMs(waits, Date.parse(at(1)), Date.parse(at(10)))).toBe(5 * HOUR);
  });

  it('starts the clock at the earliest run that worked on the pull request, not at a review of it', () => {
    expect(figures([run({ startedAt: at(4) }), run({ startedAt: at(2), link: 'flow' }), run({ startedAt: at(1), link: 'trigger' })]).leadTimeMs).toBe(8 * HOUR);
  });

  it('adds up all runs, splits a run shared by two pull requests and marks a missing price', () => {
    expect(figures([run({ usage: usage(3) }), run({ usage: usage(4), pullRequests: 2 })])).toMatchObject({ costUsd: 5, costPartial: false });
    expect(figures([run({ usage: usage(3) }), run({ usage: null })])).toMatchObject({ costUsd: 3, costPartial: true });
    expect(figures([run({ usage: usage(3) }), run({ usage: null, usedAgent: false })])).toMatchObject({ costUsd: 3, costPartial: false });
    expect(figures([run({ usage: null })])).toMatchObject({ costUsd: null, costPartial: false });
    expect(figures([run({ usage: usage(0, true) })])).toMatchObject({ costUsd: null });
  });

  it('counts rework only until the pull request ended', () => {
    const rework = [
      { cause: 'gate_rejected' as const, at: at(3) },
      { cause: 'review_loop' as const, at: at(11) },
    ];
    expect(figures([run({ rework })])).toMatchObject({ rework: 1, causes: ['gate_rejected'] });
  });

  it('leaves rework and waiting empty when a run began before recording did', () => {
    const early = figuresOf(pull([run({ startedAt: at(1) })]), at(2));
    expect(early).toMatchObject({ rework: null, waitingMs: null, costUsd: 1 });
    expect(summarize([early])).toMatchObject({ merged: 1, firstTime: { accepted: 0, ended: 0, leftOut: 1 }, rework: { median: null, count: 0, leftOut: 1 }, waitingMs: { median: null, leftOut: 1 } });
  });

  it('judges the first time on everything that ended, the rest on merged work', () => {
    const reworked = figures([run({ rework: [{ cause: 'result_revised', at: at(2) }] })]);
    const summary = summarize([figures([run()]), reworked, figures([run({ usage: usage(50) })], { state: 'closed' })]);
    expect(summary).toMatchObject({
      merged: 2,
      closedUnmerged: 1,
      firstTime: { accepted: 1, ended: 3, leftOut: 0 },
      costUsd: { median: 1, count: 2 },
      rework: { median: 0.5, total: 1, causes: { gate_rejected: 0, decision_changed: 0, result_revised: 1, review_loop: 0 } },
    });
  });

  it('lists only readable runs and says how much it hides', () => {
    const open = figures([run({ id: 'mine' }), run({ readable: false })]);
    const hidden = figures([run({ readable: false })]);
    const closed = figures([run()], { state: 'closed' });
    const list = listBehind('merged', [open, hidden, closed], 10);
    expect(list).toMatchObject({ more: 0, hiddenPullRequests: 1, pullRequests: [{ hiddenRuns: 1, runs: [{ id: 'mine' }] }] });
    expect(list.pullRequests).toHaveLength(1);
    expect(listBehind('first_time', [open, closed], 1)).toMatchObject({ more: 1 });
  });
});
