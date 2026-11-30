import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { serverContract } from '@/lib/server-contract';
import type { ChannelMemberInfo, ChannelSummary } from './types';

const CH = '11111111-1111-4111-8111-111111111111';
const AGENT = '22222222-2222-4222-8222-222222222222';
const updateChannel = vi.fn(async () => ({}));

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' } }),
  useServerCapability: (await import('@/lib/server-contract')).useServerCapability,
}));
vi.mock('./api', () => ({
  chatKeys: { channel: (id: string) => ['chat', 'channel', id], channels: (id: string) => ['chat', 'channels', id], routerLog: (id: string) => ['chat', 'router-log', id] },
  chatApi: {
    updateChannel: (...args: unknown[]) => updateChannel(...(args as [])),
    routerLog: async () => [
      {
        id: 'd1',
        channelId: CH,
        messageId: 'm1',
        authorId: 'u-me',
        outcome: 'passed',
        agentId: AGENT,
        score: 0.8,
        reason: 'pytanie o testy',
        candidates: [{ agentId: AGENT, relevance: 3, signals: ['topic'], matched: ['testy'], score: 0.8 }],
        createdAt: '2026-11-28T10:00:00.000Z',
      },
    ],
  },
}));
vi.mock('./hooks', () => ({ useLookup: () => ({ userName: () => 'Ala', agentName: () => 'Tester', actorName: () => 'Tester' }) }));

import { RoutedNote } from './components/RoutedNote';
import { RouterSettings } from './dialogs/RouterSettings';

afterEach(cleanup);

const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const channel = { id: CH, kind: 'public', name: 'qa', agentRouter: { enabled: false, maxPerHour: 6, topics: {} } } as unknown as ChannelSummary;
const members = [{ kind: 'agent', id: AGENT, name: 'Tester', avatarUrl: null, role: 'member', joinedAt: '' }] as ChannelMemberInfo[];

describe('RoutedNote (idea F3)', () => {
  it('says why a routed agent answers; nothing for an ordinary reply', () => {
    const { container, rerender } = render(<RoutedNote m={{ author: { kind: 'agent', id: AGENT }, metadata: { routed: { score: 0.9, reason: 'prośba o testy regresji', decisionId: 'd1' } } }} />);
    expect(screen.getByText('Odpowiada bez @wzmianki, bo:')).toBeTruthy();
    expect(container.textContent).toContain('prośba o testy regresji');
    rerender(<RoutedNote m={{ author: { kind: 'agent', id: AGENT }, metadata: {} }} />);
    expect(container.textContent).toBe('');
  });
});

describe('RouterSettings', () => {
  it('is off by default, warns who pays, and saves the switch with topics', async () => {
    wrap(<RouterSettings channel={channel} canManage members={members} />);
    const sw = screen.getByRole('switch', { name: 'Agenci mogą odpowiadać bez @wzmianki' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Płaci osoba, która napisała wiadomość.')).toBeTruthy();
    expect(await screen.findByText('pominął')).toBeTruthy();
    fireEvent.click(sw);
    fireEvent.change(screen.getByLabelText('Tester'), { target: { value: 'testy, release' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz' }));
    await vi.waitFor(() => expect(updateChannel).toHaveBeenCalledWith(CH, { agentRouter: { enabled: true, maxPerHour: 6, topics: { [AGENT]: ['testy', 'release'] } } }));
  });

  it('on a server without the router: explains instead of a switch (PLQ-421)', () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['dm-tabs'] });
    wrap(<RouterSettings channel={channel} canManage members={members} />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('nie obsługuje jeszcze odpowiedzi bez @wzmianki');
    serverContract.reset();
  });

  it('members without rights only see the state', () => {
    wrap(<RouterSettings channel={channel} canManage={false} members={members} />);
    expect(screen.getByRole('switch').hasAttribute('disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Zapisz' })).toBeNull();
    expect(screen.getByText(/Wyłączone\. Włączyć to mogą/)).toBeTruthy();
  });
});
