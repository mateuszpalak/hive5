import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const navigate = vi.hoisted(() => vi.fn());
const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
const startDm = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/chat/c1', search: {} } }),
  useNavigate: () => navigate,
}));
vi.mock('@/lib/api', () => ({ api: { get: apiGet, post: apiPost, patch: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('../session', () => ({
  useSession: () => ({ user: { id: 'me', name: 'Ja', email: 'ja@acme.example', avatarUrl: null }, org: { id: 'org-1', name: 'Acme', role: 'member' } }),
}));

import { useQuery } from '@tanstack/react-query';
import { registerModuleContributions } from '@/lib/provides';
import { ProfileCardHost } from './ProfileCardHost';
import { ProfileTrigger } from './ProfileTrigger';
import { closeProfileCard } from './store';
import { localTimeHint, offsetLabel, offsetMinutes, statusExpiry, statusLine, timeZoneLabel } from './format';
import { StatusMark, StatusText, agentStatus, statusUntil } from '@/ui';
import { profilePatch } from './OwnProfileCard';

function useAgentProfile(agentId: string | null | undefined) {
  return useQuery({ queryKey: ['agent', agentId], enabled: Boolean(agentId), queryFn: () => apiGet(`/api/agents/${agentId}`) as Promise<{ agent: never }> });
}
registerModuleContributions([
  { id: 'agents', provides: { useAgentProfile } },
  { id: 'chat', provides: { startDm } },
]);

const ala = {
  orgId: 'org-1',
  userId: 'u-ala',
  role: 'admin',
  joinedAt: '2025-03-03T10:00:00Z',
  online: true,
  user: {
    id: 'u-ala',
    name: 'Ala Kowalska',
    email: 'ala@acme.example',
    avatarUrl: null,
    createdAt: '2025-03-03T10:00:00Z',
    title: 'Frontend developer',
    timezone: 'Asia/Tokyo',
    statusEmoji: '🌴',
    statusText: 'Na urlopie',
    avatarCustom: false,
  },
};
const bee = {
  id: 'a-bee',
  slug: 'reviewer',
  name: 'Recenzent',
  avatar: null,
  role: 'Przegląda pull requesty',
  description: 'Czyta zmiany i zostawia uwagi.',
  provider: 'claude',
  model: 'sonnet',
  permissions: 'ask_first',
  skills: ['code-review', 'github'],
  apps: [],
  ownerId: 'u-ala',
  authorId: 'u-ala',
  status: 'idle',
  disabledAt: null,
};

function renderWith(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  act(() => closeProfileCard());
  cleanup();
  navigate.mockReset();
  apiGet.mockReset();
  apiPost.mockReset();
});

describe('profile card', () => {
  it('opens a person card from a name, traps nothing outside and closes on Esc with focus back on the trigger', async () => {
    apiGet.mockImplementation(async (path: string) => (path.endsWith('/members') ? { members: [ala] } : { member: ala }));
    renderWith(
      <>
        <ProfileTrigger target={{ kind: 'user', id: 'u-ala' }} name="Ala Kowalska" labelled>
          Ala Kowalska
        </ProfileTrigger>
        <ProfileCardHost />
      </>,
    );
    const trigger = screen.getByRole('button', { name: 'Ala Kowalska' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Ala Kowalska' });
    expect(apiGet).toHaveBeenCalledWith('/api/orgs/org-1/members/u-ala', expect.anything());
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    expect(dialog.textContent).toContain('Frontend developer');
    expect(dialog.textContent).toContain('Na urlopie');
    expect(dialog.textContent).not.toContain('🌴');
    expect(dialog.textContent).toContain('ala@acme.example');
    expect(dialog.textContent).toContain('Administrator');
    expect(screen.getByRole('button', { name: /Napisz wiadomość/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Otwórz profil/ }));
    expect(navigate).toHaveBeenCalledWith({ to: '/people/$userId', params: { userId: 'u-ala' } });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(trigger);
    await screen.findByRole('dialog');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('shows an agent with model, permissions, owner and skills, and starts a DM', async () => {
    apiGet.mockImplementation(async (path: string) => (path === '/api/agents/a-bee' ? { agent: bee } : { members: [ala] }));
    startDm.mockResolvedValue({ id: 'dm-1' });
    renderWith(
      <>
        <ProfileTrigger target={{ kind: 'agent', id: 'a-bee' }} name="Recenzent">
          avatar
        </ProfileTrigger>
        <ProfileCardHost />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Profil: Recenzent' }));
    const dialog = await screen.findByRole('dialog', { name: /Recenzent/ });
    expect(dialog.textContent).toContain('Przegląda pull requesty');
    expect(dialog.textContent).toContain('claude · sonnet');
    expect(dialog.textContent).toContain('Pytaj najpierw');
    expect(dialog.textContent).toContain('code-review');
    expect(await screen.findByRole('button', { name: /Właściciel: Ala Kowalska/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Zleć zadanie/ }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/$agentId', params: { agentId: 'a-bee' }, search: { task: '1' } });

    fireEvent.click(screen.getByRole('button', { name: 'Profil: Recenzent' }));
    await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Napisz wiadomość/ }));
    });
    expect(startDm).toHaveBeenCalledWith([{ kind: 'agent', id: 'a-bee' }]);
    expect(navigate).toHaveBeenCalledWith({ to: '/chat/$channelId', params: { channelId: 'dm-1' } });
  });

  it('closes on a click outside', async () => {
    apiGet.mockResolvedValue({ member: ala, members: [ala] });
    renderWith(
      <>
        <ProfileTrigger target={{ kind: 'user', id: 'u-ala' }} name="Ala Kowalska">
          A
        </ProfileTrigger>
        <p>poza</p>
        <ProfileCardHost />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Profil: Ala Kowalska' }));
    await screen.findByRole('dialog');
    fireEvent.pointerDown(screen.getByText('poza'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('profile format', () => {
  const now = new Date('2026-01-15T12:00:00Z');
  it('formats offsets and local time', () => {
    expect(offsetMinutes('Asia/Tokyo', now)).toBe(540);
    expect(offsetMinutes('Asia/Kolkata', now)).toBe(330);
    expect(offsetLabel(-330)).toBe('UTC−5:30');
    expect(offsetLabel(60)).toBe('UTC+1');
    expect(timeZoneLabel('America/New_York', now)).toBe('New York · America (UTC−5)');
    expect(localTimeHint('Asia/Tokyo', 'Europe/Warsaw', now)).toEqual({ time: '21:00', diff: '8 godz. później niż u Ciebie' });
    expect(localTimeHint('Europe/Warsaw', 'Europe/Warsaw', now)).toEqual({ time: '13:00', diff: null });
    expect(localTimeHint('Asia/Kolkata', 'Europe/Warsaw', now)?.diff).toBe('4 godz. 30 min później niż u Ciebie');
    expect(localTimeHint(null)).toBeNull();
    expect(localTimeHint('Not/AZone')).toBeNull();
  });

  it('builds the status line', () => {
    expect(statusLine({ statusEmoji: '🌴', statusText: 'Na urlopie' })).toBe('Na urlopie');
    expect(statusLine({ statusEmoji: '🌴', statusText: '' })).toBeNull();
    expect(statusLine({ statusEmoji: null, statusText: '' })).toBeNull();
  });

  it('sends only the changed profile fields', () => {
    const base = { name: 'Ala', title: '', timezone: '', statusText: '', avatarEmoji: '' };
    expect(profilePatch(base, { ...base })).toEqual({});
    expect(profilePatch(base, { ...base, name: ' Ala K ', timezone: 'Europe/Warsaw' })).toEqual({ name: 'Ala K', timezone: 'Europe/Warsaw' });
    expect(profilePatch({ ...base, avatarEmoji: '🦊', timezone: 'UTC' }, base)).toEqual({ avatarEmoji: null, timezone: null });
  });
});

describe('F11: statuses with an expiry', () => {
  const now = new Date(2025, 10, 27, 13, 0, 0);

  it('hides an expired status and says when it ends', () => {
    const at = (h: number, m = 0, day = 27) => new Date(2025, 10, day, h, m).toISOString();
    expect(statusLine({ statusEmoji: '📅', statusText: 'Na spotkaniu', statusExpiresAt: at(14) }, now)).toBe('Na spotkaniu · do 14:00');
    expect(statusLine({ statusEmoji: '📅', statusText: 'Na spotkaniu', statusExpiresAt: at(12) }, now)).toBeNull();
    expect(statusUntil(at(23, 59), now)).toBe('do końca dnia');
    expect(statusUntil(at(9, 30, 28), now)).toBe('do jutra, 09:30');
    expect(statusUntil(at(23, 59, 30), now)).toBe('do niedzieli');
    expect(statusUntil(at(10, 0, 20 + 15), now)).toMatch(/^do \d+ grudnia$/);
    expect(statusUntil(null, now)).toBeNull();
  });

  it('turns the „Usuń status” choice into an expiry', () => {
    expect(statusExpiry('never', '', now)).toBeNull();
    expect(statusExpiry('keep', '', now)).toBeUndefined();
    expect(new Date(statusExpiry('1h', '', now)!).getTime() - now.getTime()).toBe(3_600_000);
    expect(new Date(statusExpiry('today', '', now)!)).toEqual(new Date(2025, 10, 27, 23, 59));
    expect(new Date(statusExpiry('week', '', now)!)).toEqual(new Date(2025, 10, 30, 23, 59));
    expect(new Date(statusExpiry('custom', '2025-11-27T16:30', now)!)).toEqual(new Date(2025, 10, 27, 16, 30));
    expect(statusExpiry('custom', '2025-11-27T09:00', now)).toBeUndefined();
    expect(statusExpiry('custom', '', now)).toBeUndefined();
  });

  it('sends the expiry only when it matters', () => {
    const base = { name: 'Ala', title: '', timezone: '', statusText: '', avatarEmoji: '', statusExpiry: 'never' as const, statusCustom: '', statusKeepAt: null };
    expect(profilePatch(base, { ...base, statusText: 'Na spotkaniu', statusExpiry: '1h' }, now)).toEqual({
      statusText: 'Na spotkaniu',
      statusEmoji: null,
      statusExpiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
    });
    expect(profilePatch(base, { ...base, statusText: 'W biurze' }, now)).toEqual({ statusText: 'W biurze', statusEmoji: null });
    const saved = { ...base, statusText: 'Na spotkaniu', statusExpiry: 'keep' as const, statusKeepAt: '2025-11-27T15:00:00.000Z' };
    expect(profilePatch(saved, { ...saved, statusText: 'Na spotkaniu z klientem' }, now)).toEqual({
      statusText: 'Na spotkaniu z klientem',
      statusEmoji: null,
      statusExpiresAt: '2025-11-27T15:00:00.000Z',
    });
    expect(profilePatch(saved, { ...saved, statusExpiry: 'never' }, now)).toEqual({ statusExpiresAt: null });
    expect(profilePatch(saved, { ...saved, statusText: '' }, now)).toEqual({ statusText: '', statusEmoji: null });
  });

  it('shows an agent status line as a mark and as text, without its emoji (D113)', () => {
    const line = { emoji: '🔍', text: 'Przeglądam PR #42', expiresAt: null, setAt: now.toISOString(), runId: 'r1' };
    const status = agentStatus({ statusLine: line });
    render(
      <>
        <StatusMark status={status} />
        <StatusText status={status} />
      </>,
    );
    expect(screen.getAllByTitle('Przeglądam PR #42').map((e) => e.textContent)).toEqual(['Status: Przeglądam PR #42', 'Status: Przeglądam PR #42']);
    expect(screen.getAllByText(/Status:/)).toHaveLength(2);
    expect(agentStatus({ statusLine: { ...line, text: ' ' } })).toBeNull();
    expect(agentStatus({ statusLine: { ...line, expiresAt: '2000-01-01T00:00:00Z' } })).toBeNull();
    expect(agentStatus({ statusLine: null })).toBeNull();
  });
});
