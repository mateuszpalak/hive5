import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const handlers = new Map<string, Set<(payload: unknown) => void>>();
let connection = 'open';
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: {},
  catalogKeys: {},
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'me' } }),
  useWsStatus: () => connection,
  useWsEvent: (type: string, fn: (payload: unknown) => void) => {
    handlers.set(type, (handlers.get(type) ?? new Set()).add(fn));
  },
  noteAgentStatus: vi.fn(),
  noteRunEvent: vi.fn(),
}));

const { AgentsRealtime } = await import('./Realtime');
const { agentKeys } = await import('./api');

const emit = (type: string, payload: unknown = { agentId: 'a1', runId: 'r1' }) => handlers.get(type)?.forEach((fn) => fn(payload));

let qc: QueryClient;
let refreshes: () => number;
const tree = () => (
  <QueryClientProvider client={qc}>
    <AgentsRealtime />
  </QueryClientProvider>
);

beforeEach(() => {
  vi.useFakeTimers();
  handlers.clear();
  connection = 'open';
  qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  refreshes = () => spy.mock.calls.filter(([f]) => JSON.stringify(agentKeys.work('o1')).startsWith(JSON.stringify(f?.queryKey).slice(0, -1)) && f?.queryKey?.[1] === 'work').length;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('who is working stays live without polling (PLQ-916)', () => {
  it.each(['agent.status.changed', 'agent.run.started', 'agent.approval.requested', 'agent.approval.decided', 'agent.plan.changed', 'agent.limit_pause.changed', 'agent.flow_budget.changed'])(
    '%s refreshes it',
    (type) => {
      render(tree());
      emit(type);
      vi.advanceTimersByTime(500);
      expect(refreshes()).toBe(1);
    },
  );

  it('a burst of events is one refresh', () => {
    render(tree());
    for (let i = 0; i < 50; i++) emit('agent.status.changed');
    vi.advanceTimersByTime(500);
    expect(refreshes()).toBe(1);
  });

  it('the first connection is not a reconnection', () => {
    connection = 'connecting';
    const { rerender } = render(tree());
    connection = 'open';
    rerender(tree());
    expect(refreshes()).toBe(0);
  });

  it('reads it again after the connection comes back, for the events missed meanwhile', () => {
    const { rerender } = render(tree());
    connection = 'closed';
    rerender(tree());
    connection = 'connecting';
    rerender(tree());
    expect(refreshes()).toBe(0);
    connection = 'open';
    rerender(tree());
    expect(refreshes()).toBe(1);
  });
});
