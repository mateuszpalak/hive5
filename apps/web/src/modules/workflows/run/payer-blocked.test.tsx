import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { parsePayerBlock, type PayerBlockFix } from '@hive/contracts';
import type { Catalog, RunDetail, RunStep } from '../types';

const post = vi.fn(async (..._args: unknown[]) => ({}));
const push = vi.fn();
let role = 'member';
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: { post: (...a: unknown[]) => post(...a) },
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org' }, hasRole: () => role === 'admin' }),
  HandoffButton: ({ target }: { target: { title: string } }) => <button>handoff {target.title}</button>,
}));
vi.mock('@tanstack/react-router', async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ history: { push } }) }));

const { PayerBlockedBox, PayerBlockedDecisionSlot } = await import('./PayerBlocked');

afterEach(() => {
  cleanup();
  post.mockClear();
  push.mockClear();
  role = 'member';
});

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const catalog = { members: [{ id: 'ada', name: 'Ada' }] } as unknown as Catalog;

function box(output: Record<string, unknown>, startedBy = 'me') {
  const step = { nodeId: 'plan', output } as unknown as RunStep;
  const detail = { run: { id: 'r1', workflowName: 'Delivery', startedBy: { kind: 'user', id: startedBy } } } as unknown as RunDetail;
  return wrap(<PayerBlockedBox detail={detail} step={step} label="Plan" block={parsePayerBlock(output)!} catalog={catalog} />);
}

const slot = (fix: PayerBlockFix, canHandOff: boolean, onDecided = vi.fn()) =>
  wrap(
    <PayerBlockedDecisionSlot
      decision={{ kind: 'workflow_blocked', ref: { runId: 'r1', nodeId: 'plan', fix, canHandOff: String(canHandOff), handoffTitle: 'Delivery: Plan' } }}
      onDecided={onDecided}
    />,
  );

describe('a step blocked on the payer (PLQ-903)', () => {
  it.each([
    ['connect_account', 'Połącz konto', '/settings?tab=ai-accounts'],
    ['add_device', 'Dodaj urządzenie', '/settings?tab=devices'],
    ['check_devices', 'Otwórz urządzenia', '/settings?tab=devices'],
  ] as const)('%s leads the payer to the fix, next to "Try again" and the handoff', (fix, label, to) => {
    slot(fix, true);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(push).toHaveBeenCalledWith(to);
    expect(screen.getByRole('button', { name: 'Spróbuj ponownie' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'handoff Delivery: Plan' })).toBeTruthy();
  });

  it('retries the step and tells the list', async () => {
    const onDecided = vi.fn();
    slot('free_limit', false, onDecided);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(post.mock.calls[0]![0]).toBe('/api/workflows/runs/r1/steps/plan/retry-payer');
  });

  it('names the provider and the reason to the payer on the run page', () => {
    box({ payerBlocked: 'no_account', payerId: 'me', payerProvider: 'codex' });
    expect(screen.getByText('Krok czeka: nie masz połączonego konta Codex.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Połącz konto' })).toBeTruthy();
  });

  it('lets the starter only hand off a step somebody else pays for', () => {
    box({ payerBlocked: 'limit', payerId: 'ada', payerProvider: 'claude' });
    expect(screen.getByText(/limit Claude osoby.*\(Ada\)/)).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['handoff Delivery: Plan']);
  });

  it('offers nothing to a participant who can neither pay nor hand off', () => {
    box({ payerBlocked: 'limit', payerId: 'ada' }, 'ada');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
