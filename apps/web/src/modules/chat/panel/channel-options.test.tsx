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
  slotEntries: () => [{ id: 'agents.autonomy' }],
}));
vi.mock('../api', () => ({
  chatKeys: {
    channel: (id: string) => ['chat', 'channel', id],
    channels: (id: string) => ['chat', 'channels', id],
    members: (id: string) => ['chat', 'members', id],
    routerLog: (id: string) => ['chat', 'router-log', id],
  },
  chatApi: {
    members: async () => members,
    updateChannel: (id: string, patch: Record<string, unknown>) => updateChannel(id, patch),
    leave: () => leave(),
    routerLog: async () => [],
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
    agentRouter: { enabled: true, maxPerHour: 6, topics: {} },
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
  it('lists what the „⋯” menu had: notifications, members, router, other modules (no runner: D65)', async () => {
    wrap(<ChannelOptions channel={channel()} canManage canWrite />);
    expect(screen.getByText('#qa')).toBeTruthy();
    expect(screen.getByText('Testy i release')).toBeTruthy();
    // open by default: notifications and members
    expect(screen.getByLabelText('Powiadamiaj mnie o')).toBeTruthy();
    expect(await screen.findByText('Tester')).toBeTruthy();
    for (const title of ['Ustawienia kanału', 'Odpowiedzi bez @wzmianki']) {
      expect(screen.getByRole('button', { name: new RegExp(title) }).getAttribute('aria-expanded')).toBe('false');
    }
    // the router's state reads while folded
    expect(within(screen.getByRole('button', { name: /Odpowiedzi bez @wzmianki/ })).getByText('Włączone')).toBeTruthy();
    // D65: where the agents run is not a channel option (Settings → Devices, per start)
    expect(screen.queryByRole('button', { name: /Gdzie pracują agenty/ })).toBeNull();
    expect(screen.getByTestId('slot-channel.options')).toBeTruthy();
  });

  it("the chat appearance is the person's setting for every conversation: read-only, changed in Settings → Appearance (PLQ-603)", () => {
    wrap(<ChannelOptions channel={channel()} canManage canWrite />);
    const row = screen.getByRole('region', { name: 'Wygląd rozmowy' });
    expect(within(row).getByText('Dymki · Duży tekst · Kompaktowo · Łąka')).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Zmień w Ustawieniach → Wygląd' }).getAttribute('href')).toBe('/settings?tab=appearance');
    // no controls here any more
    expect(screen.queryByRole('radiogroup', { name: 'Układ' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Wygląd rozmowy/ })).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('archiving and leaving wait for a confirmation', async () => {
    wrap(<ChannelOptions channel={channel()} canManage canWrite />);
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
    wrap(<ChannelOptions channel={channel({ isDefault: true })} canManage={false} canWrite />);
    expect(screen.queryByRole('button', { name: /Ustawienia kanału/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zarchiwizuj kanał' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Opuść kanał' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Gdzie pracują agenty/ })).toBeNull();
  });

  it('remembers which sections are open', () => {
    const { unmount } = wrap(<ChannelOptions channel={channel()} canManage canWrite />);
    fireEvent.click(screen.getByRole('button', { name: /Członkowie/ }));
    fireEvent.click(screen.getByRole('button', { name: /Odpowiedzi bez @wzmianki/ }));
    unmount();
    wrap(<ChannelOptions channel={channel()} canManage canWrite />);
    expect(screen.getByRole('button', { name: /Członkowie/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: /Odpowiedzi bez @wzmianki/ }).getAttribute('aria-expanded')).toBe('true');
  });
});
