import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { serverContract } from '@/lib/server-contract';

const decisionTokens = vi.fn(async (): Promise<unknown[]> => []);

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' } }),
  useServerCapability: (await import('@/lib/server-contract')).useServerCapability,
}));
vi.mock('../api', () => ({ chatApi: { decisionTokens: () => decisionTokens(), createDecisionToken: vi.fn(), revokeDecisionToken: vi.fn() } }));
vi.mock('../hooks', () => ({ useChannels: () => ({ data: [] }) }));

import { DecisionTokensCard } from './DecisionTokensCard';

afterEach(() => {
  cleanup();
  serverContract.reset();
  decisionTokens.mockReset();
  decisionTokens.mockImplementation(async () => []);
});

const wrap = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DecisionTokensCard />
    </QueryClientProvider>,
  );

describe('DecisionTokensCard (PLQ-432 × PLQ-421)', () => {
  it('shows the card on a server with decision requests', async () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['decisions'] });
    wrap();
    expect(screen.getByText('Tokeny decyzji')).toBeTruthy();
    await vi.waitFor(() => expect(decisionTokens).toHaveBeenCalled());
  });

  it('stays away (and asks nothing) on a server without them', () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['dm-tabs'] });
    const { container } = wrap();
    expect(container.textContent).toBe('');
    expect(decisionTokens).not.toHaveBeenCalled();
  });

  // D69: a flat section with a grouped list, an empty state with one button, the form in a dialog (D63)
  it('shows an empty state whose one button opens the create dialog', async () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['decisions'] });
    const { container } = wrap();
    expect(await screen.findByText('Brak tokenów decyzji.')).toBeTruthy();
    expect(container.querySelector('[data-list-empty]')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: 'Utwórz token' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(await screen.findByRole('dialog', { name: 'Utwórz token decyzji' })).toBeTruthy();
    expect(screen.getByLabelText('Nazwa')).toBeTruthy();
  });

  it('lists the tokens as rows with the channel chip and a revoke action', async () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['decisions'] });
    decisionTokens.mockImplementation(async () => [
      { id: 't1', name: 'CI', channelId: 'c1', channelName: 'deploys', expiresAt: '2027-03-01T00:00:00Z', lastUsedAt: null, createdAt: '2026-12-01T00:00:00Z' },
      { id: 't2', name: 'Backup', channelId: null, channelName: null, expiresAt: '2027-12-01T00:00:00Z', lastUsedAt: null, createdAt: '2026-12-01T00:00:00Z' },
    ]);
    const { container } = wrap();
    expect(await screen.findByText('CI')).toBeTruthy();
    expect(container.querySelectorAll('[data-list-group] [data-list-row]')).toHaveLength(2);
    expect(screen.getByText('deploys')).toBeTruthy();
    expect(screen.getByText('dowolny kanał')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unieważnij token CI' })).toBeTruthy();
    // with tokens, the create button moves to the section's heading
    expect(screen.getAllByRole('button', { name: 'Utwórz token' })).toHaveLength(1);
  });
});
