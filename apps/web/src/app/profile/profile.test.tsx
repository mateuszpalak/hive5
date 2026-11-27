import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const navigate = vi.hoisted(() => vi.fn());
const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/chat/c1', search: {} } }),
  useNavigate: () => navigate,
}));
vi.mock('@/lib/api', () => ({ api: { get: apiGet, post: apiPost, patch: vi.fn() }, ApiError: class extends Error {} }));
vi.mock('../session', () => ({
  useSession: () => ({ user: { id: 'me', name: 'Ja', email: 'ja@acme.example', avatarUrl: null }, org: { id: 'org-1', name: 'Acme', role: 'member' } }),
}));

import { ProfileCardHost } from './ProfileCardHost';
import { ProfileTrigger } from './ProfileTrigger';
import { closeProfileCard } from './store';
import { localTimeHint, offsetLabel, offsetMinutes, statusLine, timeZoneLabel } from './format';
import { profilePatch } from './OwnProfileCard';

const ala = {
  orgId: 'org-1',
  userId: 'u-ala',
  role: 'admin',
  joinedAt: '2025-03-03T10:00:00Z',
  online: true,
  user: { id: 'u-ala', name: 'Ala Kowalska', email: 'ala@acme.example', avatarUrl: null, createdAt: '2025-03-03T10:00:00Z', title: 'Frontend developer', timezone: 'Asia/Tokyo', statusEmoji: '🌴', statusText: 'Na urlopie', avatarCustom: false },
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
    expect(apiGet).toHaveBeenCalledWith('/api/orgs/org-1/members/u-ala');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(dialog);
    expect(dialog.textContent).toContain('Frontend developer');
    expect(dialog.textContent).toContain('🌴 Na urlopie');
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
    apiPost.mockResolvedValue({ channel: { id: 'dm-1' } });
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
    expect(apiPost).toHaveBeenCalledWith('/api/chat/dms', { members: [{ kind: 'agent', id: 'a-bee' }] });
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
    expect(statusLine({ statusEmoji: '🌴', statusText: 'Na urlopie' })).toBe('🌴 Na urlopie');
    expect(statusLine({ statusEmoji: null, statusText: '' })).toBeNull();
  });

  it('sends only the changed profile fields', () => {
    const base = { name: 'Ala', title: '', timezone: '', statusEmoji: '', statusText: '', avatarEmoji: '' };
    expect(profilePatch(base, { ...base })).toEqual({});
    expect(profilePatch(base, { ...base, name: ' Ala K ', timezone: 'Europe/Warsaw', statusEmoji: '🌴' })).toEqual({ name: 'Ala K', timezone: 'Europe/Warsaw', statusEmoji: '🌴' });
    expect(profilePatch({ ...base, avatarEmoji: '🦊', timezone: 'UTC' }, base)).toEqual({ avatarEmoji: null, timezone: null });
  });
});
