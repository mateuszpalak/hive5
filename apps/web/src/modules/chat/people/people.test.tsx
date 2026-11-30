import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageSquare } from 'lucide-react';
import type { OrgMemberProfile, PresenceStatus } from '@hive/contracts';
import type { NavItem } from '@/module-api';
import type { ChannelSummary, DirectoryAgent } from '../types';

const navigate = vi.hoisted(() => vi.fn());
const openDm = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  members: [] as unknown[],
  agents: [] as unknown[],
  channels: [] as unknown[],
  online: new Map<string, string>(),
  role: 'member' as 'member' | 'admin' | 'owner',
  membersError: null as Error | null,
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/chat/people' } }),
}));
vi.mock('@/app/session', () => ({ useSession: () => ({ user: { id: 'me' } }) }));
vi.mock('@/app/modules', () => ({ rightSidebarSections: [] }));
vi.mock('../hooks', () => ({
  useDirectory: () => ({ data: { users: [], agents: state.agents }, isLoading: false, isError: false, error: null, refetch: vi.fn() }),
  useChannels: () => ({ data: state.channels }),
}));
vi.mock('../api', () => ({ chatApi: { openDm }, chatKeys: { channels: (org: string) => ['chat', 'channels', org] } }));
vi.mock('@/shell', async () => {
  const panel = await import('@/app/right-panel');
  const { roleAtLeast } = await import('@hive/contracts');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    ...(await vi.importActual<object>('@/lib/fuzzy')),
    ...panel,
    useSession: () => ({ user: { id: 'me' }, org: { id: 'org1', name: 'Ul' }, hasRole: (r: 'member' | 'admin' | 'owner') => roleAtLeast(state.role, r) }),
    useOrgMembers: () =>
      state.membersError
        ? { data: undefined, isLoading: false, isError: true, error: state.membersError, refetch: vi.fn() }
        : { data: { members: state.members }, isLoading: false, isError: false, error: null, refetch: vi.fn() },
    useOnlineUsers: () => state.online,
    useServerCapability: () => true,
    ORG_ROLE_LABEL: { owner: 'Właściciel', admin: 'Administrator', member: 'Członek' },
    InviteDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog">Zaproszenie</div> : null),
    PersonProfileCard: ({ userId }: { userId: string }) => <p>Karta osoby {userId}</p>,
    slotEntries: () => [],
  };
});

import { resetRightPanelState } from '@/app/right-panel';
import { RightSidebar } from '@/app/RightSidebar';
import { closeChatProfile } from '../profile-panel';
import { PeoplePage } from './PeoplePage';
import { agentRows, existingDm, groupRows, matchesQuery, personRows } from './people';

const CHAT: NavItem = { to: '/chat', label: 'Czat', icon: MessageSquare, order: 0 };

const member = (id: string, name: string, patch: { email?: string; title?: string; role?: 'owner' | 'admin' | 'member' } = {}): OrgMemberProfile =>
  ({
    orgId: 'org1',
    userId: id,
    role: patch.role ?? 'member',
    joinedAt: '2026-11-01T00:00:00Z',
    online: false,
    user: { id, name, email: patch.email ?? `${id}@hive.test`, avatarUrl: null, createdAt: '2026-11-01T00:00:00Z', title: patch.title ?? '' },
  }) as OrgMemberProfile;

const agent = (id: string, name: string, slug: string, status = 'idle', role = 'Reviewer'): DirectoryAgent => ({ id, name, slug, avatar: null, role, status });

const cmp = (a: string, b: string) => a.localeCompare(b, 'pl');

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <PeoplePage />
      <RightSidebar section={CHAT} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  act(() => closeChatProfile());
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetRightPanelState();
  navigate.mockReset();
  openDm.mockReset();
  Object.assign(state, { members: [], agents: [], channels: [], online: new Map(), role: 'member', membersError: null });
});

describe('people list logic (PLQ-498)', () => {
  const presence = (m: Record<string, PresenceStatus>) => (id: string) => m[id] ?? 'offline';

  it('leaves me out, sorts online first, then away, then by name', () => {
    const rows = personRows([member('me', 'Ja'), member('u1', 'Zenon'), member('u2', 'Łukasz'), member('u3', 'Adam'), member('u4', 'Basia')], 'me', presence({ u1: 'online', u4: 'away' }));
    const { people } = groupRows(rows, [], '', cmp);
    expect(people.map((r) => r.name)).toEqual(['Zenon', 'Basia', 'Adam', 'Łukasz']);
  });

  it('puts working agents first, then by name; unknown statuses count as idle', () => {
    const rows = agentRows([agent('a1', 'Zeta', 'zeta'), agent('a2', 'Beta', 'beta', 'working'), agent('a3', 'Alfa', 'alfa', 'weird')]);
    expect(groupRows([], rows, '', cmp).agents.map((r) => [r.name, r.status])).toEqual([
      ['Beta', 'working'],
      ['Alfa', 'idle'],
      ['Zeta', 'idle'],
    ]);
  });

  it('searches name, e-mail, @handle and title without case or diacritics', () => {
    const [ala] = personRows([member('u1', 'Łucja Nowak', { email: 'lucja@firma.example', title: 'Frontend' })], 'me', () => 'offline');
    const [bee] = agentRows([agent('a1', 'Recenzent', 'reviewer-bee')]);
    expect(matchesQuery(ala!, 'lucja')).toBe(true);
    expect(matchesQuery(ala!, 'NOWAK luc')).toBe(true);
    expect(matchesQuery(ala!, 'firma.example')).toBe(true);
    expect(matchesQuery(ala!, 'frontend')).toBe(true);
    expect(matchesQuery(ala!, 'backend')).toBe(false);
    expect(matchesQuery(bee!, '@reviewer')).toBe(true);
    expect(matchesQuery(bee!, '   ')).toBe(true);
  });

  it('finds my one-to-one DM with the person or agent, never a group DM or an archived one', () => {
    const dm = (id: string, kind: string, members: { kind: 'user' | 'agent'; id: string }[], patch: Partial<ChannelSummary> = {}) =>
      ({ id, kind, name: id, members, ...patch }) as unknown as ChannelSummary;
    const channels = [
      dm('group', 'group_dm', [
        { kind: 'user', id: 'me' },
        { kind: 'user', id: 'u1' },
        { kind: 'user', id: 'u2' },
      ]),
      dm(
        'old',
        'dm',
        [
          { kind: 'user', id: 'me' },
          { kind: 'user', id: 'u2' },
        ],
        { archivedAt: '2026-11-02T00:00:00Z' },
      ),
      dm('with-u1', 'dm', [
        { kind: 'user', id: 'me' },
        { kind: 'user', id: 'u1' },
      ]),
      dm('with-bee', 'dm', [
        { kind: 'user', id: 'me' },
        { kind: 'agent', id: 'u1' },
      ]),
    ];
    expect(existingDm(channels, 'me', { kind: 'user', id: 'u1' })?.id).toBe('with-u1');
    expect(existingDm(channels, 'me', { kind: 'agent', id: 'u1' })?.id).toBe('with-bee');
    expect(existingDm(channels, 'me', { kind: 'user', id: 'u2' })).toBeNull();
    expect(existingDm(undefined, 'me', { kind: 'user', id: 'u1' })).toBeNull();
  });
});

describe('Chat → People page (PLQ-498)', () => {
  function seed() {
    state.members = [member('me', 'Ja'), member('u1', 'Ala', { title: 'Frontend' }), member('u2', 'Bartek', { role: 'admin' })];
    state.agents = [agent('a1', 'Recenzent', 'reviewer', 'working', 'Code review')];
    state.online = new Map([['u2', 'online']]);
  }

  it('lists people and agents in two groups, online first, with title or org role', () => {
    seed();
    renderPage();
    const people = screen.getByRole('region', { name: 'Ludzie' });
    const rows = within(people).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getAllByRole('button')[0]!.getAttribute('aria-label'))).toEqual(['Profil: Bartek', 'Profil: Ala']);
    expect(within(rows[0]!).getByText('Administrator')).toBeTruthy();
    expect(within(rows[1]!).getByText('Frontend')).toBeTruthy();
    expect(within(people).getByText('2 osoby')).toBeTruthy();
    expect(within(people).queryByText('Ja')).toBeNull();
    const agents = screen.getByRole('region', { name: 'Agenty' });
    expect(within(agents).getByText('@reviewer · Code review')).toBeTruthy();
    expect(within(agents).getByText('1 agent')).toBeTruthy();
  });

  it('filters both groups by the search box and offers to clear a search with no match', () => {
    seed();
    renderPage();
    const search = screen.getByRole('searchbox', { name: 'Szukaj po nazwie, e-mailu lub @nazwie' });
    fireEvent.change(search, { target: { value: 'ala' } });
    expect(screen.getByRole('button', { name: 'Profil: Ala' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Profil: Bartek' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Agenty' })).toBeNull();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('Nikt nie pasuje do „zzz”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Wyczyść wyszukiwanie' }));
    expect(screen.getByRole('button', { name: 'Profil: Bartek' })).toBeTruthy();
  });

  it('a row opens the profile in the right sidebar', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    seed();
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Profil: Ala' }));
    expect(screen.getByText('Karta osoby u1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Profil: Ala' }).getAttribute('aria-current')).toBe('true');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('"Message" goes straight to an existing DM without creating one', () => {
    seed();
    state.channels = [
      {
        id: 'dm-ala',
        kind: 'dm',
        members: [
          { kind: 'user', id: 'me' },
          { kind: 'user', id: 'u1' },
        ],
      },
    ];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Napisz do: Ala' }));
    expect(openDm).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'dm-ala' } });
  });

  it('"Message" creates the DM with an agent when there is none and opens it', async () => {
    seed();
    openDm.mockResolvedValue({ id: 'dm-new' });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Napisz do: Recenzent' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'dm-new' } }));
    expect(openDm).toHaveBeenCalledWith([{ kind: 'agent', id: 'a1' }]);
  });

  it('only me in the org: an admin gets the invite button, a member a hint', () => {
    state.members = [member('me', 'Ja')];
    state.role = 'admin';
    const view = renderPage();
    expect(screen.getByText('Na razie jesteś tu tylko Ty')).toBeTruthy();
    const people = screen.getByRole('region', { name: 'Ludzie' });
    fireEvent.click(within(people).getByRole('button', { name: 'Zaproś osoby' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('W organizacji nie ma jeszcze agentów.')).toBeTruthy();
    view.unmount();
    state.role = 'member';
    renderPage();
    expect(screen.queryByRole('button', { name: 'Zaproś osoby' })).toBeNull();
    expect(screen.getByText(/Poproś administratora/)).toBeTruthy();
  });

  it('shows an error with "Try again" when the member list fails', () => {
    state.membersError = new Error('boom');
    renderPage();
    expect(screen.getByText('Nie udało się wczytać osób z organizacji')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Spróbuj ponownie' })).toBeTruthy();
  });
});
