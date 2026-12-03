import { describe, expect, it } from 'vitest';
import { DEFAULT_FLOW_BUDGET, flowBudgetGrant, flowBudgetHits, longFlowSettingsSchema, raisedFlowBudget, type FlowBudgetUsage } from './agent-decisions.ts';
import { tallyShare, tallyWindowShare, type WindowTally } from './limit-guard.ts';

/** PLQ-561 PR 7 (D57): the flow budget's pure rules. */

const usage = (over: Partial<FlowBudgetUsage> = {}): FlowBudgetUsage => ({ unreviewedDecisions: 0, runs: 1, windowShares: {}, elapsedHours: 0, ...over });

describe('flow budget limits', () => {
  it('reaches each limit on its own', () => {
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage())).toEqual([]);
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ unreviewedDecisions: 19 }))).toEqual([]);
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ unreviewedDecisions: 20 }))).toEqual([{ limit: 'decisions', provider: null, used: 20, allowed: 20 }]);
    // a running run counts itself: exactly 50 runs keep working, a 51st does not start
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ runs: 50 }))).toEqual([]);
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ runs: 50 }), 1)).toEqual([{ limit: 'runs', provider: null, used: 51, allowed: 50 }]);
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ windowShares: { claude: 59.9, codex: null } }))).toEqual([]);
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ windowShares: { claude: 20, codex: 61 } }))).toEqual([{ limit: 'window', provider: 'codex', used: 61, allowed: 60 }]);
    expect(flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ elapsedHours: 24.04 }))).toEqual([{ limit: 'duration', provider: null, used: 24, allowed: 24 }]);
  });

  it('"Continue (+N)" raises every reached limit past its use, within the bounds', () => {
    const hits = flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ unreviewedDecisions: 20, windowShares: { claude: 64.2 } }));
    expect(raisedFlowBudget(DEFAULT_FLOW_BUDGET, hits)).toEqual({ ...DEFAULT_FLOW_BUDGET, maxUnreviewedDecisions: 30, maxWindowSharePercent: 85 });
    expect(flowBudgetGrant(DEFAULT_FLOW_BUDGET, hits)).toBe(10);
    const runs = flowBudgetHits(DEFAULT_FLOW_BUDGET, usage({ runs: 50 }), 1);
    expect(raisedFlowBudget(DEFAULT_FLOW_BUDGET, runs)?.maxRuns).toBe(61);
    // at most 7 days: a week-long flow can only end
    const week = { ...DEFAULT_FLOW_BUDGET, maxDurationHours: 168 };
    const late = flowBudgetHits(week, usage({ elapsedHours: 168 }));
    expect(raisedFlowBudget(week, late)).toBeNull();
    expect(flowBudgetGrant(week, late)).toBe(0);
    expect(
      raisedFlowBudget({ ...DEFAULT_FLOW_BUDGET, maxDurationHours: 165 }, flowBudgetHits({ ...DEFAULT_FLOW_BUDGET, maxDurationHours: 165 }, usage({ elapsedHours: 165.2 })))?.maxDurationHours,
    ).toBe(168);
  });

  it('"Resume after reset" is chosen up front and off by default', () => {
    const base = { mode: 'decide_and_report', budget: DEFAULT_FLOW_BUDGET, planFirstAtStart: false } as const;
    expect(longFlowSettingsSchema.parse(base)).toMatchObject({ resumeAfterReset: false });
    expect(longFlowSettingsSchema.parse({ ...base, resumeAfterReset: true })).toMatchObject({ resumeAfterReset: true });
  });
});

describe('window share of a long flow', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 3, h)).toISOString();
  const feed = (readings: [number, string | null][]): WindowTally => readings.reduce<WindowTally | null>((t, [usedPercent, resetsAt]) => tallyWindowShare(t, { usedPercent, resetsAt }), null)!;

  it('counts from the first reading within one window', () => {
    expect(tallyShare(feed([[50, at(14)]]))).toBe(0);
    expect(
      tallyShare(
        feed([
          [50, at(14)],
          [62, at(14)],
          [80, at(14)],
        ]),
      ),
    ).toBe(30);
  });

  it('sums the windows the flow spans (up to the last reading of each)', () => {
    // 50 → 80 in the first window (30), then 35 in the next one, then 40 more in a third
    const t = feed([
      [50, at(14)],
      [80, at(14)],
      [35, at(19)],
      [70, at(19)],
      [5, at(24)],
      [5, at(24)],
    ]);
    expect(tallyShare(t)).toBe(30 + 70 + 5);
    // a drop in use without a reset time is a reset too
    expect(
      tallyShare(
        feed([
          [40, null],
          [70, null],
          [10, null],
        ]),
      ),
    ).toBe(40);
  });
});
