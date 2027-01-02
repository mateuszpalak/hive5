import { useQuery, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MotionGlobalConfig } from 'motion/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardDecision } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useAgentList: () => ({ data: [] }),
  api: { post: (...a: unknown[]) => post(...a) },
  ModuleSlot: ({ props }: { props: { onDecided: () => void } }) => <button onClick={props.onDecided}>card</button>,
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: vi.fn() } }) }));

const { DecisionsWidget } = await import('./DecisionsWidget');
const { withDecidedRows } = await import('./decided-rows');

const handoff = (id: string): DashboardDecision => ({ key: `handoff:${id}`, kind: 'handoff', title: `Take over ${id}`, link: '/x', createdAt: '2026-12-31T10:00:00Z', ref: { handoffId: id } });
let onServer: DashboardDecision[] = [];

function Home() {
  const { data = [] } = useQuery({ queryKey: ['dashboard', 'o1'], queryFn: () => Promise.resolve(onServer) });
  return <DecisionsWidget decisions={data} activity={[]} />;
}
const open = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Home />
    </QueryClientProvider>,
  );

beforeEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  setLocalePreference('en');
  onServer = [handoff('a'), handoff('b')];
});
afterEach(() => {
  cleanup();
  post.mockReset();
  MotionGlobalConfig.skipAnimations = false;
  setLocalePreference('pl');
});

describe('a decided row (PLQ-999, D238)', () => {
  it('stays in its place while it folds, also after the server dropped it', () => {
    const [a, b, c] = [handoff('a'), handoff('b'), handoff('c')];
    const decided = new Map([[b.key, { decision: b, at: 1, said: 'Accepted', folding: false }]]);
    expect(withDecidedRows([a, b, c], decided).map((r) => r.decision.key)).toEqual([a.key, b.key, c.key]);
    expect(withDecidedRows([a, c], decided).map((r) => [r.decision.key, r.decided !== null])).toEqual([
      [a.key, false],
      [b.key, true],
      [c.key, false],
    ]);
  });

  it('says what was decided without buttons, then leaves the list', async () => {
    post.mockImplementation(() => {
      onServer = [handoff('b')];
      return Promise.resolve({});
    });
    open();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Accept' }))[0]!);
    expect((await screen.findByRole('status')).textContent).toBe('Accepted');
    expect(screen.getByText('Take over a')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Accept' })).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Take over a')).toBeNull(), { timeout: 3000 });
    expect(screen.getByText('Take over b')).toBeTruthy();
  });

  it('comes back when the server still waits for the decision, and a failed decision changes nothing', async () => {
    post.mockRejectedValueOnce(new Error('offline'));
    onServer = [handoff('a')];
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('status')).toBeNull();
    post.mockResolvedValue({});
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept' }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await screen.findByRole('status');
    expect(await screen.findByRole('button', { name: 'Accept' }, { timeout: 3000 })).toBeTruthy();
  });
});
