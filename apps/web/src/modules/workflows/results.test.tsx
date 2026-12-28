import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FactoryResultList, FactoryResults } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const get = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: unknown }) => children }));
vi.mock('@/shell', async (original) => ({ ...(await original<Record<string, unknown>>()), api: { get }, useSession: () => ({ org: { id: 'org' } }) }));
vi.mock('./api', () => ({ useCatalog: () => ({ data: undefined }), useWorkflows: () => ({ data: undefined }), wfKeys: { results: (...key: unknown[]) => key } }));

import { ResultsTab } from './ResultsTab';
import { formatSpan, measureView, periodStart, pullRequestFigure } from './results-logic';

const HOUR = 3_600_000;
const results = (over: Partial<FactoryResults> = {}): FactoryResults => ({
  scope: 'mine',
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-28T00:00:00.000Z',
  recordedSince: '2026-11-01T00:00:00.000Z',
  merged: 12,
  closedUnmerged: 2,
  open: 0,
  unchecked: 0,
  notCounted: 0,
  leadTimeMs: { median: 3 * HOUR, count: 12, leftOut: 0 },
  costUsd: { median: 1.2, count: 11, leftOut: 1, partial: 1 },
  firstTime: { accepted: 7, ended: 14, leftOut: 0 },
  rework: { median: 0.5, count: 12, leftOut: 0, total: 6, causes: { gate_rejected: 4, decision_changed: 0, result_revised: 2, review_loop: 0 } },
  waitingMs: { median: 0, count: 12, leftOut: 0 },
  ...over,
});
const list: FactoryResultList = {
  measure: 'cost',
  more: 0,
  hiddenPullRequests: 2,
  pullRequests: [
    {
      id: 'p',
      repo: 'acme/app',
      number: 7,
      url: null,
      state: 'merged',
      endedAt: '2026-12-20T10:00:00.000Z',
      leadTimeMs: HOUR,
      costUsd: null,
      costPartial: false,
      rework: 0,
      waitingMs: null,
      runs: [{ id: 'run-1', workflowName: 'Build', startedAt: '2026-12-20T09:00:00.000Z', link: 'created' }],
      hiddenRuns: 1,
    },
  ],
};

beforeEach(() => setLocalePreference('en'));
afterEach(() => {
  cleanup();
  get.mockReset();
  setLocalePreference('pl');
});

function show(data: FactoryResults) {
  get.mockImplementation(async (url: string) => (url.endsWith('/runs') ? list : data));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ResultsTab projectId={undefined} />
    </QueryClientProvider>,
  );
}

describe('factory results', () => {
  it('shows a share only from ten cases on, before that the plain count', () => {
    expect(measureView('first_time', results()).value).toBe('50%');
    const few = measureView('first_time', results({ firstTime: { accepted: 3, ended: 4, leftOut: 1 } }));
    expect(few.value).toBe('3 of 4');
    expect(few.notes.join(' ')).toMatch(/1 started before recording/);
    expect(measureView('first_time', results({ firstTime: { accepted: 0, ended: 0, leftOut: 0 } })).value).toBeNull();
  });

  it('marks a lower bound of the cost and says what is left out', () => {
    const cost = measureView('cost', results());
    expect(cost.value).toBe('≥ $1.20');
    expect(cost.notes.join(' ')).toMatch(/median of 11.*lower bound.*1 without a reported cost/);
    expect(measureView('cost', results({ costUsd: { median: null, count: 0, leftOut: 3, partial: 0 } }))).toMatchObject({ value: null });
  });

  it('names the causes of rework', () => {
    expect(measureView('rework', results()).notes).toContain('6 rounds in total (rejected at a gate: 4, result sent back: 2)');
  });

  it('writes spans in minutes, hours and days, and starts a period at local midnight', () => {
    expect([0, 5 * 60_000, 3 * HOUR + 60_000, 50 * HOUR].map(formatSpan)).toEqual(['under 1 min', '5 min', '3 h 1 min', '2 d 2 h']);
    expect(periodStart(7, new Date(2026, 11, 28, 15))).toEqual(new Date(2026, 11, 22));
  });

  it('never shows missing data of one pull request as a number', () => {
    const pr = list.pullRequests[0]!;
    expect(pullRequestFigure('cost', pr)).toBe('no cost reported');
    expect(pullRequestFigure('waiting', pr)).toBe('not recorded');
    expect(pullRequestFigure('rework', pr)).toBe('no rework');
  });

  it('gives every number its definition and opens the runs behind it', async () => {
    show(results());
    await screen.findByText(/The clock starts with the first workflow run/);
    expect(screen.getAllByRole('button', { expanded: false })).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: /^Cost per merged pull request/ }));
    await screen.findByText('acme/app #7');
    expect(screen.getByText('Build')).toBeTruthy();
    expect(screen.getByText('1 run you may not read')).toBeTruthy();
    expect(screen.getByText(/2 pull requests are counted but not shown/)).toBeTruthy();
    expect(get).toHaveBeenLastCalledWith('/api/workflows/results/runs', expect.anything(), { query: expect.objectContaining({ measure: 'cost' }) });
  });

  it('says once that a few pull requests are not a trend', async () => {
    show(results({ merged: 3, closedUnmerged: 1 }));
    expect(await screen.findAllByText(/not as a trend/)).toHaveLength(1);
  });

  it('explains an empty period, open work and when recording began', async () => {
    show(results({ merged: 0, closedUnmerged: 0, open: 2, scope: 'org', recordedSince: '2026-12-27T00:00:00.000Z' }));
    await screen.findByText(/2 pull requests are still open/);
    expect(screen.getByText(/Recorded since/)).toBeTruthy();
    expect(screen.getByText(/direct messages and private channels/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('result-cost')).toBeNull());
  });
});
