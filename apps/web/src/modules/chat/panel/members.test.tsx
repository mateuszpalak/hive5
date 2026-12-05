import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { ChannelMemberInfo, ChannelSummary } from '../types';

const CH = '11111111-1111-4111-8111-111111111111';
const removeMember = vi.fn(async () => ({}));
const leave = vi.fn(async () => ({}));
const navigate = vi.fn();
const members: ChannelMemberInfo[] = [
  { kind: 'user', id: 'u-me', name: 'Ala', avatarUrl: null, role: 'owner', joinedAt: '' },
  { kind: 'user', id: 'u-bob', name: 'Bob', avatarUrl: null, role: 'member', joinedAt: '' },
  { kind: 'agent', id: 'a1', name: 'Tester', avatarUrl: null, role: 'member', joinedAt: '' },
];

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate, useRouter: () => ({ history: { push: vi.fn() } }) }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' }, projects: [], settings: {} }),
  usePresence: () => null,
}));
vi.mock('../api', () => ({
  chatKeys: {
    channel: (id: string) => ['chat', 'channel', id],
    channels: (id: string) => ['chat', 'channels', id],
    members: (id: string) => ['chat', 'members', id],
  },
  chatApi: { members: async () => members, removeMember: () => removeMember(), addMembers: async () => ({}), leave: () => leave() },
}));
vi.mock('../hooks', () => ({
  useMentionCandidates: () => [],
  useDirectory: () => ({ data: { agents: [], users: [] } }),
}));

import { MembersDialog } from './ConversationMembers';
import { LeaveConversationDialog } from './LeaveConversation';

const channel = (over: Partial<ChannelSummary> = {}) =>
  ({ id: CH, kind: 'public', name: 'qa', topic: '', isMember: true, isDefault: false, memberCount: 3, archivedAt: null, ...over }) as unknown as ChannelSummary;

const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  removeMember.mockClear();
  leave.mockClear();
});
afterEach(cleanup);

describe('the Members dialog from the conversation header (D74)', () => {
  it('a channel: the list with the count, adding, and removing for managers (never myself)', async () => {
    wrap(<MembersDialog channel={channel()} canManage open onClose={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Członkowie (3)' });
    expect(await within(dialog).findByText('Tester')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Dodaj osoby lub agenty' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Usuń Ala' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Usuń Bob' }));
    await vi.waitFor(() => expect(removeMember).toHaveBeenCalled());
  });

  it('a member without rights adds but does not remove; an archived channel adds nobody', async () => {
    wrap(<MembersDialog channel={channel()} canManage={false} open onClose={() => {}} />);
    expect(await screen.findByText('Bob')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dodaj osoby lub agenty' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Usuń/ })).toBeNull();
    cleanup();
    wrap(<MembersDialog channel={channel({ archivedAt: '2026-11-29T00:00:00.000Z' })} canManage open onClose={() => {}} />);
    expect(await screen.findByText('Bob')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dodaj osoby lub agenty' })).toBeNull();
  });

  it('a group DM only lists its members: nobody joins (D14), the content stays with them (D11)', async () => {
    wrap(<MembersDialog channel={channel({ kind: 'group_dm', name: '' })} canManage open onClose={() => {}} />);
    expect(await screen.findByText('Bob')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dodaj osoby lub agenty' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Usuń/ })).toBeNull();
    expect(screen.getByText(/odpowiada tu jako gość/)).toBeTruthy();
    expect(screen.getByText(/Administratorzy widzą wyłącznie użycie i koszt/)).toBeTruthy();
  });

  it('leaving a group DM waits for a confirmation', async () => {
    wrap(<LeaveConversationDialog channel={channel({ kind: 'group_dm' })} open onClose={() => {}} />);
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Opuścić rozmowę?' })).getByRole('button', { name: 'Opuść' }));
    await vi.waitFor(() => expect(leave).toHaveBeenCalled());
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat' }));
  });
});
