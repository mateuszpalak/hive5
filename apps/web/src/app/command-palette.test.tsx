import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatChannelsResponseSchema, knowledgeSearchResponseSchema } from '@hive/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const CH_GENERAL = '11111111-1111-4111-8111-111111111111';
const CH_LODZ = '22222222-2222-4222-8222-222222222222';
const CH_DM = '33333333-3333-4333-8333-333333333333';
const CH_NEW = '44444444-4444-4444-8444-444444444444';

const nav = vi.hoisted(() => ({ pathname: '/dashboard', push: vi.fn() }));
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { get: http.get, post: http.post }, ApiError: class extends Error {} }));
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: { push: nav.push } }),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: nav.pathname, search: {} } }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock('./modules', () => ({
  webModules: [],
  navItems: [],
  sectionRoutes: [],
  sidebarSections: [],
  settingsSections: [
    { id: 'devices', panel: 'devices', label: 'Urządzenia', hint: 'Komputery, na których mogą pracować agenty', scope: 'personal', keywords: ['herdr'], order: 15, component: () => null },
    { id: 'tailscale', panel: 'integrations', label: 'Tailscale', hint: 'Łączenie serwera', scope: 'org', order: 60, minRole: 'admin', component: () => null },
    { id: 'a2a', panel: 'integrations', label: 'Agenty A2A', hint: 'Agenty z innych serwerów', scope: 'org', keywords: ['agent card'], order: 35, component: () => null },
  ],
  moduleOf: () => undefined,
  moduleProviders: [],
  moduleBackgrounds: [],
}));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ja', email: 'ja@acme.example' },
    org: { id: 'org-1', name: 'Acme', role: 'member' },
    orgs: [{ id: 'org-1', name: 'Acme', role: 'member' }],
    projects: [{ id: 'p1', name: 'Sklep', slug: 'sklep' }],
    project: null,
    settings: {},
    hasRole: () => false,
    setOrg: vi.fn(),
    setProject: vi.fn(),
    updateSettings: vi.fn(async () => {}),
  }),
}));

import { CommandPaletteHost } from './CommandPalette';
import { GlobalShortcuts } from './GlobalShortcuts';
import { loadRecents } from '@/lib/recents';
import { registerModuleContributions } from '@/lib/provides';
import { ChatShortcuts, chatPaletteSources, useChatChannels, useChatDirectory } from '../modules/chat/palette';
import { tasksPaletteSources } from '../modules/tasks/palette';
import { knowledgePaletteSources } from '../modules/knowledge/palette';
import { workflowsPaletteSources } from '../modules/workflows/palette';

registerModuleContributions([
  { id: 'chat', paletteSources: chatPaletteSources, provides: { useChatChannels, useChatDirectory } },
  { id: 'knowledge', paletteSources: knowledgePaletteSources },
  { id: 'tasks', paletteSources: tasksPaletteSources },
  { id: 'workflows', paletteSources: workflowsPaletteSources },
]);

const channels = [
  { id: CH_GENERAL, kind: 'public', name: 'ogólny', isDefault: true, unread: 0, mentions: 0, lastMessageAt: null, createdAt: '2026-01-01T00:00:00Z' },
  { id: CH_LODZ, kind: 'public', name: 'łódź-biuro', unread: 4, mentions: 0, lastMessageAt: null, createdAt: '2026-01-01T00:00:00Z' },
  {
    id: CH_DM,
    kind: 'dm',
    name: '',
    unread: 1,
    mentions: 0,
    lastMessageAt: '2026-02-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    members: [
      { kind: 'user', id: 'me' },
      { kind: 'user', id: 'u2' },
    ],
  },
];
const directory = {
  users: [
    { id: 'me', name: 'Ja', email: 'ja@acme.example', avatarUrl: null },
    { id: 'u2', name: 'Ala Kowalska', email: 'ala@acme.example', avatarUrl: null },
  ],
  agents: [{ id: 'a1', slug: 'reviewer', name: 'Recenzent', avatar: null, role: 'Code review', status: 'idle' }],
};

beforeAll(() => {
  Element.prototype.scrollIntoView ??= function scrollIntoView() {};
});

beforeEach(() => {
  localStorage.clear();
  nav.pathname = '/dashboard';
  http.get.mockImplementation(async (path: string, ...rest: unknown[]) => {
    const opts = rest.at(-1) as { query?: Record<string, unknown> } | undefined;
    if (path === '/api/chat/channels') return { channels };
    if (path === '/api/chat/directory') return directory;
    if (path === '/api/workflows') return { workflows: [{ id: 'w1', name: 'Wydanie wersji', slug: 'release', description: '' }] };
    if (path === '/api/knowledge/search') return { hits: [{ doc: { id: 'd1', title: 'Jak wdrażać', tags: [] }, snippet: 'proces <mark>wdrożenia</mark>', rank: 1 }] };
    if (path.startsWith('/api/tasks/projects/')) return { tasks: opts?.query?.['q'] ? [{ id: 't1', number: 12, title: 'Naprawić wdrożenie' }] : [] };
    if (path === '/api/chat/search') return { results: [] };
    throw new Error(`unexpected GET ${path}`);
  });
  http.post.mockImplementation(async (path: string) => {
    if (path === '/api/chat/dms') return { channel: { id: CH_NEW } };
    return {};
  });
});

afterEach(() => {
  cleanup();
  http.get.mockReset();
  http.post.mockReset();
  nav.push.mockReset();
});

function renderShell() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <GlobalShortcuts />
      <ChatShortcuts />
      <CommandPaletteHost />
    </QueryClientProvider>,
  );
}

const press = (key: string, mods: Partial<KeyboardEventInit> = {}, target: EventTarget = window) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
  });

describe('Settings shortcut (D236)', () => {
  it('Ctrl+, opens Settings', () => {
    renderShell();
    press(',', { ctrlKey: true, code: 'Comma' });
    expect(nav.push).toHaveBeenCalledWith('/settings');
  });
});

describe('⌘K palette', () => {
  it('opens with Ctrl+K, finds a channel without Polish diacritics and opens it', async () => {
    renderShell();
    press('k', { ctrlKey: true, code: 'KeyK' });
    const input = await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…');
    fireEvent.change(input, { target: { value: 'lodz' } });
    const row = await screen.findByText('łódź-biuro');
    fireEvent.click(row);
    expect(nav.push).toHaveBeenCalledWith(`/chat/${CH_LODZ}`);
    expect(loadRecents('org-1')[0]).toMatchObject({ to: `/chat/${CH_LODZ}`, label: 'łódź-biuro', kind: 'channel' });
    expect(screen.queryByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…')).toBeNull();
  });

  it('shows unread conversations and commands with an empty query; DMs use the other person’s name', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    expect(await screen.findByText('Nieprzeczytane')).toBeTruthy();
    expect(await screen.findByText('Ala Kowalska')).toBeTruthy();
    expect(screen.getByText('Nowa wiadomość')).toBeTruthy();
    expect(screen.getByText('Skróty klawiaturowe')).toBeTruthy();
  });

  it('finds the Support page and „Zgłoś problem” by what people type when something breaks (PLQ-466)', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: 'pomoc' } });
    fireEvent.click(await screen.findByText('Zgłoś problem'));
    expect(nav.push).toHaveBeenCalledWith('/support?tab=report#zglos-problem');

    press('k', { ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: 'support' } });
    fireEvent.click(await screen.findByRole('option', { name: /^Support/ }));
    expect(nav.push).toHaveBeenLastCalledWith('/support');
  });

  it('„Mój profil” opens my own profile page (PLQ-467)', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: 'mój profil' } });
    fireEvent.click(await screen.findByText('Mój profil'));
    expect(nav.push).toHaveBeenCalledWith('/people/me');
  });

  it('finds every settings panel the person may open, by name or keyword (PLQ-682)', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    const input = await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…');
    fireEvent.change(input, { target: { value: 'herdr' } });
    fireEvent.click(await screen.findByRole('option', { name: /Ustawienia: Urządzenia/ }));
    expect(nav.push).toHaveBeenCalledWith('/settings?tab=devices');

    press('k', { ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: 'tokeny' } });
    fireEvent.click(await screen.findByRole('option', { name: /Ustawienia: Tokeny API/ }));
    expect(nav.push).toHaveBeenLastCalledWith('/settings?tab=tokens');

    press('k', { ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: 'połączenia' } });
    expect(await screen.findByRole('option', { name: /Ustawienia: Urządzenia/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Ustawienia: Tailscale/ })).toBeNull();
  });

  it('finds a section of a merged panel by its hint and keywords, and by the name of its panel (PLQ-948)', async () => {
    renderShell();
    for (const query of ['innych serwerów', 'agent card', 'integracje']) {
      press('k', { ctrlKey: true });
      fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: query } });
      fireEvent.click(await screen.findByRole('option', { name: /Ustawienia: Agenty A2A/ }));
      expect(nav.push).toHaveBeenLastCalledWith('/settings?tab=a2a');
    }
  });

  it('searches tasks and knowledge on the server', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…'), { target: { value: 'wdroż' } });
    expect(await screen.findByText('Jak wdrażać')).toBeTruthy();
    expect(await screen.findByText('Naprawić wdrożenie')).toBeTruthy();
    expect(screen.getByText('SKLE-12 · Sklep')).toBeTruthy();
    expect(http.get).toHaveBeenCalledWith('/api/knowledge/search', knowledgeSearchResponseSchema, { query: { q: 'wdroż', limit: 6 } });
    fireEvent.click(screen.getByText('Jak wdrażać'));
    expect(nav.push).toHaveBeenCalledWith('/knowledge/doc/d1');
  });

  it('turns message operators into chips: autocomplete, filtered message search, Backspace removes', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    const input = await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…');
    fireEvent.change(input, { target: { value: 'from:@al' } });
    fireEvent.click(await screen.findByText('ala@acme.example'));
    expect(await screen.findByLabelText('Usuń filtr Autor: Ala Kowalska')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Szukaj w wiadomościach…'), { target: { value: 'has:link ' } });
    expect(await screen.findByLabelText('Usuń filtr Zawiera: link')).toBeTruthy();
    await waitFor(() => expect(http.get).toHaveBeenCalledWith('/api/chat/search', expect.anything(), { query: { q: '', from: 'user:u2', has: 'link', limit: 12 } }));
    expect(await screen.findByText(/Brak wiadomości z tymi filtrami/)).toBeTruthy();
    const field = screen.getByPlaceholderText('Szukaj w wiadomościach…');
    fireEvent.keyDown(field, { key: 'Backspace' });
    await waitFor(() => expect(screen.queryByLabelText('Usuń filtr Zawiera: link')).toBeNull());
    expect(screen.getByLabelText('Usuń filtr Autor: Ala Kowalska')).toBeTruthy();
  });

  it('Ctrl+Shift+K starts a new message: pick a person → open the DM', async () => {
    renderShell();
    press('K', { ctrlKey: true, shiftKey: true, code: 'KeyK' });
    const input = await screen.findByPlaceholderText('Do kogo chcesz napisać?');
    fireEvent.change(input, { target: { value: 'ala' } });
    fireEvent.click(await screen.findByText('Ala Kowalska'));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/chat/${CH_NEW}`));
    expect(http.post).toHaveBeenCalledWith('/api/chat/dms', { members: [{ kind: 'user', id: 'u2' }] }, expect.anything());
    expect(screen.queryByText('Ja')).toBeNull();
  });

  it('Esc closes the palette', async () => {
    renderShell();
    press('k', { ctrlKey: true });
    const input = await screen.findByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByPlaceholderText('Szukaj kanałów, osób, zadań, dokumentów…')).toBeNull();
  });
});

describe('global shortcuts', () => {
  it('Alt+↓ / Alt+↑ jump between unread conversations', async () => {
    nav.pathname = `/chat/${CH_GENERAL}`;
    renderShell();
    await waitFor(() => expect(http.get).toHaveBeenCalledWith('/api/chat/channels', chatChannelsResponseSchema));
    await act(async () => {});
    press('ArrowDown', { altKey: true });
    expect(nav.push).toHaveBeenLastCalledWith(`/chat/${CH_LODZ}`);
    press('ArrowUp', { altKey: true });
    expect(nav.push).toHaveBeenLastCalledWith(`/chat/${CH_DM}`);
  });

  it('Esc marks the open conversation as read (not while typing)', async () => {
    nav.pathname = `/chat/${CH_LODZ}`;
    renderShell();
    await waitFor(() => expect(http.get).toHaveBeenCalledWith('/api/chat/channels', chatChannelsResponseSchema));
    await act(async () => {});
    const composer = document.createElement('textarea');
    composer.value = 'piszę…';
    document.body.appendChild(composer);
    press('Escape', {}, composer);
    expect(http.post).not.toHaveBeenCalled();
    composer.remove();
    await waitFor(
      () => {
        press('Escape');
        expect(http.post).toHaveBeenCalledWith(`/api/chat/channels/${CH_LODZ}/read`, { allTabs: true });
      },
      { timeout: 5000 },
    );
  });

  it('Ctrl+/ shows the shortcuts help', async () => {
    renderShell();
    press('/', { ctrlKey: true, code: 'Slash' });
    expect(await screen.findByText('Skróty klawiaturowe')).toBeTruthy();
    expect(screen.getByText('Poprzedni nieprzeczytany kanał')).toBeTruthy();
    expect(screen.getAllByText(/^Ctrl\+/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Ctrl')).toBeNull();
    expect(screen.queryByText(/panel opcji/)).toBeNull();
  });
});
