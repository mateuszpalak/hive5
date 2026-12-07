import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import type { ChannelMemberInfo, ChannelSummary } from '../types';

const CH = '11111111-1111-4111-8111-111111111111';
const updateChannel = vi.fn(async (_id: string, patch: Record<string, unknown>) => ({ id: CH, name: 'qa', archivedAt: patch['archived'] ? '2026-11-29T00:00:00.000Z' : null }));
const leave = vi.fn(async () => ({}));
const navigate = vi.fn();
const updateSettings = vi.fn(async () => ({}));
const members: ChannelMemberInfo[] = [
  { kind: 'user', id: 'u-me', name: 'Ala', avatarUrl: null, role: 'owner', joinedAt: '' },
  { kind: 'agent', id: 'a1', name: 'Tester', avatarUrl: null, role: 'member', joinedAt: '' },
];

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouter: () => ({ history: { push: vi.fn() } }),
  Link: ({ to, search, children, className }: { to: string; search?: { tab?: string }; children: ReactNode; className?: string }) => (
    <a href={search?.tab ? `${to}?tab=${search.tab}` : to} className={className}>
      {children}
    </a>
  ),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({
    user: { id: 'u-me' },
    org: { id: 'o1' },
    projects: [],
    settings: { chatAppearance: { layout: 'bubbles', textSize: 'l', density: 'compact', wallpaper: 'meadow' } },
    updateSettings,
  }),
  useServerCapability: () => true,
  usePresence: () => null,
  ModuleSlot: ({ name }: { name: string }) => <div data-testid={`slot-${name}`} />,
}));
vi.mock('../api', () => ({
  chatKeys: {
    channel: (id: string) => ['chat', 'channel', id],
    channels: (id: string) => ['chat', 'channels', id],
    members: (id: string) => ['chat', 'members', id],
  },
  chatApi: {
    members: async () => members,
    updateChannel: (id: string, patch: Record<string, unknown>) => updateChannel(id, patch),
    leave: () => leave(),
  },
}));
vi.mock('../hooks', () => ({
  useMentionCandidates: () => [],
  useDirectory: () => ({ data: { agents: [], users: [] } }),
  useLookup: () => ({ userName: () => 'Ala', agentName: () => 'Tester' }),
}));

import { ChannelOptions } from './ChannelOptions';

const channel = (over: Partial<ChannelSummary> = {}) =>
  ({
    id: CH,
    kind: 'public',
    name: 'qa',
    topic: 'Testy i release',
    isMember: true,
    isDefault: false,
    memberCount: 2,
    archivedAt: null,
    projectId: null,
    ttlDays: null,
    notificationLevel: null,
    ...over,
  }) as unknown as ChannelSummary;

const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  localStorage.clear();
  updateChannel.mockClear();
  leave.mockClear();
});
afterEach(cleanup);

describe('ChannelOptions (PLQ-464)', () => {
  it('holds only the channel settings (D78): no router, autonomy, chain brake or board; no notifications, members or appearance (D75)', () => {
    wrap(<ChannelOptions channel={channel()} canManage />);
    expect(screen.getByText('#qa')).toBeTruthy();
    expect(screen.getByText('Testy i release', { selector: 'p' })).toBeTruthy();
    // the settings form is open, not folded
    expect(screen.getByRole('textbox', { name: 'Nazwa' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zapisz zmiany' })).toBeTruthy();
    // D78: nothing but the settings
    expect(screen.queryByText(/Odpowiedzi bez @wzmianki/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Poziom autonomii|Hamulec|Domyślna tablica/ })).toBeNull();
    // D75: the bell, the Members button and Settings → Appearance hold these
    expect(screen.queryByLabelText('Powiadamiaj mnie o')).toBeNull();
    expect(screen.queryByRole('button', { name: /Powiadomienia/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Członkowie/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Wygląd rozmowy' })).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('saves a changed name', async () => {
    wrap(<ChannelOptions channel={channel()} canManage />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Nazwa' }), { target: { value: 'qa-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz zmiany' }));
    await vi.waitFor(() => expect(updateChannel).toHaveBeenCalledWith(CH, { name: 'qa-2' }));
  });

  it('archiving and leaving wait for a confirmation', async () => {
    wrap(<ChannelOptions channel={channel()} canManage />);
    fireEvent.click(screen.getByRole('button', { name: 'Zarchiwizuj kanał' }));
    expect(updateChannel).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Zarchiwizować #qa?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Zarchiwizuj' }));
    await vi.waitFor(() => expect(updateChannel).toHaveBeenCalledWith(CH, { archived: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Opuść kanał' }));
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Opuścić #qa?' })).getByRole('button', { name: 'Opuść' }));
    await vi.waitFor(() => expect(leave).toHaveBeenCalled());
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat' }));
  });

  it('a member without rights: no settings, no archive; the default channel cannot be left', () => {
    wrap(<ChannelOptions channel={channel({ isDefault: true })} canManage={false} />);
    expect(screen.queryByRole('textbox', { name: 'Nazwa' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zarchiwizuj kanał' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Opuść kanał' })).toBeNull();
  });
});
