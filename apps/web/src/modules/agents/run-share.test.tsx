import { runShareResponseSchema } from '@hive/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RunSharesResponse } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
const del = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  PageMenu: (await import('@/app/shell/PageBar')).PageMenu,
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a), delete: (...a: unknown[]) => del(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Bartek' }, hasRole: () => false }),
  useOrgMembers: () => ({
    data: {
      members: [
        { userId: 'u1', user: { name: 'Bartek', email: 'b@x' } },
        { userId: 'u2', user: { name: 'Cezary', email: 'c@x' } },
        { userId: 'u3', user: { name: 'Eryk', email: 'e@x', avatarUrl: 'https://lh3.test/eryk.jpg' } },
      ],
    },
  }),
}));

import type { AgentRunDetails } from '@hive/contracts';
import { RunMenu } from './run/RunHeader';

const run = { id: 'r1', actingUserId: 'u1', executorUserId: null } as AgentRunDetails;
const openMenu = async () => fireEvent.click(await screen.findByRole('button', { name: 'Więcej działań' }));
const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};
const response = (over: Partial<RunSharesResponse> = {}): RunSharesResponse => ({ shares: [], canShare: true, blocked: null, channel: null, ...over });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('sharing from the run menu (PLQ-615)', () => {
  it('shares with a person and with the run channel; lists and removes a share', async () => {
    get.mockResolvedValue(
      response({
        channel: { id: 'c1', name: 'general' },
        shares: [{ id: 's1', runId: 'r1', userId: 'u3', channelId: null, name: 'Eryk', sharedBy: 'u1', createdAt: '2026-12-04T00:00:00Z' }],
      }),
    );
    post.mockResolvedValue({ share: {} });
    del.mockResolvedValue({ ok: true });
    wrap(<RunMenu run={run} canHandOff={false} />);
    await openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Udostępniono (1)' }));

    const select = screen.getByTestId('run-share-person') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Wybierz osobę…', 'Cezary']);
    expect(document.querySelector('img[alt="Eryk"]')?.getAttribute('src')).toBe('https://lh3.test/eryk.jpg');
    fireEvent.change(select, { target: { value: 'u2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Udostępnij' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/shares', { userId: 'u2' }, runShareResponseSchema));

    fireEvent.click(screen.getByRole('button', { name: 'Udostępnij kanałowi #general' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/shares', { channelId: 'c1' }, runShareResponseSchema));

    fireEvent.click(screen.getByRole('button', { name: 'Przestań udostępniać: Eryk' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/agents/runs/r1/shares/s1'));
  });

  it('nothing for a run that cannot be shared and is not (a DM run)', async () => {
    get.mockResolvedValue(response({ canShare: false, blocked: 'direct' }));
    const { container } = wrap(<RunMenu run={run} canHandOff={false} />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('someone it is shared with sees who reads it, without controls', async () => {
    get.mockResolvedValue(response({ canShare: false, shares: [{ id: 's1', runId: 'r1', userId: null, channelId: 'c1', name: 'design', sharedBy: 'u9', createdAt: '2026-12-04T00:00:00Z' }] }));
    wrap(<RunMenu run={{ ...run, actingUserId: 'u9' }} canHandOff={false} />);
    await openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Udostępniono (1)' }));
    expect(screen.getByText('#design')).toBeTruthy();
    expect(screen.queryByTestId('run-share-person')).toBeNull();
    expect(screen.queryByRole('button', { name: /Przestań udostępniać/ })).toBeNull();
  });
});
