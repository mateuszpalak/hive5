import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({ state: {} as object, push: vi.fn(), waiting: [] as string[], fetched: vi.fn() }));
vi.mock('@tanstack/react-router', () => {
  const router = { history: { push: nav.push } };
  return { useRouter: () => router, useRouterState: ({ select }: { select: (s: object) => unknown }) => select({ location: { state: nav.state } }) };
});
vi.mock('./session', () => ({ useSession: () => ({ org: { id: 'o1' }, project: null }) }));
vi.mock('./status-bar/data', () => ({ statusDashboardKey: () => ['dashboard', 'o1', ''] }));
vi.mock('./module-provided', () => {
  const fetchDashboard = async () => {
    nav.fetched();
    return { decisions: nav.waiting.map((key, i) => ({ key, kind: 'workflow_gate', title: key, link: '/', createdAt: `2026-12-28T10:0${i}:00Z`, ref: {} })) };
  };
  return { useDashboardFetcher: () => fetchDashboard };
});

import { NeedsReturnWatcher } from './NeedsReturnWatcher';

let decide: () => Promise<unknown>;
let saveSomethingElse: () => Promise<unknown>;

function RunPageButtons() {
  decide = useMutation({ meta: { answersADecision: true }, mutationFn: async () => 1 }).mutateAsync;
  saveSomethingElse = useMutation({ mutationFn: async () => 1 }).mutateAsync;
  return null;
}

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NeedsReturnWatcher />
      <RunPageButtons />
    </QueryClientProvider>,
  );

beforeEach(() => {
  nav.state = { needsReturn: { key: 'a', queue: ['b', 'c'] } };
  nav.waiting = ['c', 'd'];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('back to the next item after a decision (D190)', () => {
  it('goes to the next item of the list that still waits', async () => {
    mount();
    await act(() => decide());
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/dashboard?tab=needs&item=c'));
  });

  it('goes to the empty list when nothing waits any more', async () => {
    nav.waiting = [];
    mount();
    await act(() => decide());
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/dashboard?tab=needs'));
  });

  it('stays when the item still waits, for example for a second vote', async () => {
    nav.waiting = ['a', 'b'];
    mount();
    await act(() => decide());
    await waitFor(() => expect(nav.fetched).toHaveBeenCalled());
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('never moves a person who opened the run another way, or who did something else there', async () => {
    mount();
    await act(() => saveSomethingElse());
    cleanup();
    nav.state = {};
    mount();
    await act(() => decide());
    expect(nav.fetched).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
  });
});
