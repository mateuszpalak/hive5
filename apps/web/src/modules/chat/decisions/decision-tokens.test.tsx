import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { serverContract } from '@/lib/server-contract';

const decisionTokens = vi.fn(async () => []);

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
  decisionTokens.mockClear();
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
});
