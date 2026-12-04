import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { ChannelSummary } from '../types';

const setNotificationLevel = vi.fn(async (id: string, level: string | null) => ({ id, notificationLevel: level ?? 'mentions', notificationLevelExplicit: level !== null }));
let channels: ChannelSummary[] = [];

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push: vi.fn() } }), Link: () => null }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' }, settings: {} }),
  usePresence: () => null,
}));
vi.mock('../api', () => ({
  chatKeys: { channels: (id: string) => ['chat', 'channels', id] },
  chatApi: { setNotificationLevel: (id: string, level: string | null) => setNotificationLevel(id, level) },
}));
vi.mock('../hooks', () => ({
  useChannels: () => ({ data: channels, isLoading: false }),
  useDirectory: () => ({ data: { agents: [], users: [] } }),
}));

import { NotificationLevelField } from '../panel/fields';
import { chosenLevel } from './NotificationMenu';
import { NotificationSettingsCard } from './NotificationSettingsCard';

const channel = (over: Partial<ChannelSummary> = {}) =>
  ({ id: 'c1', kind: 'public', name: 'qa', isMember: true, archivedAt: null, notificationLevel: null, notificationLevelExplicit: false, ...over }) as unknown as ChannelSummary;

const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  setNotificationLevel.mockClear();
  channels = [];
});
afterEach(cleanup);

describe('the "(default)" notification level behaves the same everywhere (PLQ-603)', () => {
  it('choosing the default level follows the default; any other level is an explicit choice', () => {
    expect(chosenLevel('public', 'mentions')).toBeNull();
    expect(chosenLevel('public', 'all')).toBe('all');
    expect(chosenLevel('public', 'none')).toBe('none');
    expect(chosenLevel('dm', 'all')).toBeNull();
    expect(chosenLevel('group_dm', 'mentions')).toBe('mentions');
    expect(chosenLevel('private', null)).toBeNull();
  });

  it('Settings → Notifications offers the same choices as the conversation options and clears the choice for the default', async () => {
    channels = [
      channel({ id: 'c1', name: 'qa', notificationLevel: 'mentions', notificationLevelExplicit: true }),
      channel({ id: 'c2', name: 'zz-loud', notificationLevel: 'all', notificationLevelExplicit: true }),
    ];
    wrap(<NotificationSettingsCard />);
    const qa = screen.getByRole('combobox', { name: /qa/ });
    // no separate "Default (…)" entry: the default level is marked "(default)", as in the bell and the options
    expect([...qa.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Wszystkie wiadomości', 'Tylko wzmianki (domyślnie)', 'Wyciszony']);
    // an explicit level equal to the default reads as the default and sorts with the unchanged channels
    expect((qa as HTMLSelectElement).value).toBe('mentions');
    const rows = screen.getAllByRole('combobox').map((s) => s.getAttribute('aria-label'));
    expect(rows[0]).toMatch(/zz-loud/);

    fireEvent.change(screen.getByRole('combobox', { name: /zz-loud/ }), { target: { value: 'mentions' } });
    await vi.waitFor(() => expect(setNotificationLevel).toHaveBeenLastCalledWith('c2', null));
    fireEvent.change(qa, { target: { value: 'none' } });
    await vi.waitFor(() => expect(setNotificationLevel).toHaveBeenLastCalledWith('c1', 'none'));
  });

  it('the conversation options do the same', async () => {
    wrap(<NotificationLevelField channel={channel({ notificationLevel: 'all', notificationLevelExplicit: true })} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'mentions' } });
    await vi.waitFor(() => expect(setNotificationLevel).toHaveBeenLastCalledWith('c1', null));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'all' } });
    await vi.waitFor(() => expect(setNotificationLevel).toHaveBeenLastCalledWith('c1', 'all'));
  });
});
