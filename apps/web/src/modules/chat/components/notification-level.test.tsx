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

  it('Settings → Notifications offers the same choices as the bell and clears the choice for the default', async () => {
    channels = [
      channel({ id: 'c1', name: 'qa', notificationLevel: 'none', notificationLevelExplicit: true }),
      channel({ id: 'c2', name: 'zz-loud', notificationLevel: 'all', notificationLevelExplicit: true }),
    ];
    wrap(<NotificationSettingsCard />);
    const qa = screen.getByRole('combobox', { name: /qa/ });
    expect([...qa.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Wszystkie wiadomości', 'Tylko wzmianki (domyślnie)', 'Wyciszony']);
    expect((qa as HTMLSelectElement).value).toBe('none');

    fireEvent.change(screen.getByRole('combobox', { name: /zz-loud/ }), { target: { value: 'mentions' } });
    await vi.waitFor(() => expect(setNotificationLevel).toHaveBeenLastCalledWith('c2', null));
    fireEvent.change(qa, { target: { value: 'all' } });
    await vi.waitFor(() => expect(setNotificationLevel).toHaveBeenLastCalledWith('c1', 'all'));
  });

  it('lists only the channels that differ from the default; another one comes in through "Add an exception" (PLQ-948)', () => {
    channels = [channel({ id: 'c1', name: 'qa' }), channel({ id: 'c2', name: 'zz-loud', notificationLevel: 'all', notificationLevelExplicit: true })];
    wrap(<NotificationSettingsCard />);
    expect(screen.queryByRole('combobox', { name: /qa/ })).toBeNull();
    expect(screen.getByRole('combobox', { name: /zz-loud/ })).toBeTruthy();
    const add = screen.getByRole('combobox', { name: 'Dodaj wyjątek' });
    expect([...add.querySelectorAll('option')].map((o) => o.textContent)).toContain('#qa');
    fireEvent.change(add, { target: { value: 'c1' } });
    expect((screen.getByRole('combobox', { name: /qa/ }) as HTMLSelectElement).value).toBe('mentions');
    expect(setNotificationLevel).not.toHaveBeenCalled();
  });
});
