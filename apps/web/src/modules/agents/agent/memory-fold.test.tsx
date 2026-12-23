import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const get = vi.fn();
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: { get: (...a: unknown[]) => get(...a) } }));

import { AgentMemoryCard } from '../AgentMemoryCard';

const memory = (visibility: 'pending' | 'team') => ({ id: 'm1', content: 'Use pnpm', visibility, tags: [], createdAt: '2026-12-20T10:00:00Z' });
const show = (visibility: 'pending' | 'team') => {
  get.mockResolvedValue({ canShare: true, memories: [memory(visibility)] });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AgentMemoryCard agentId="a1" />
    </QueryClientProvider>,
  );
};

afterEach(cleanup);

describe('agent memory fold', () => {
  it('starts open and says so when an entry waits for my decision', async () => {
    show('pending');
    expect(await screen.findByText('Use pnpm')).toBeTruthy();
    expect(screen.getByText('1 czeka na Ciebie').closest('[data-tone="waiting"]')).toBeTruthy();
  });

  it('stays closed with a count when nothing waits', async () => {
    show('team');
    expect(await screen.findByRole('button', { name: /Pamięć agenta\s*1/ })).toBeTruthy();
    expect(screen.queryByText('Use pnpm')).toBeNull();
  });
});
