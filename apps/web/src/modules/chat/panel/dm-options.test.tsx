import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import type { ChatConversationImport, ChatConversationSummary } from '@hive/contracts';
import type { ChannelMemberInfo, ChannelSummary, ConversationList } from '../types';
import { DmOptions, type DmTabsOptions } from './DmOptions';

const CH = '11111111-1111-4111-8111-111111111111';
const leave = vi.fn(async () => ({}));
const navigate = vi.fn();
const updateSettings = vi.fn(async () => ({}));
let settings: Record<string, unknown> = {};
const members: ChannelMemberInfo[] = [
  { kind: 'user', id: 'u-me', name: 'Ala', avatarUrl: null, role: 'member', joinedAt: '' },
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
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' }, projects: [], settings, updateSettings }),
  useServerCapability: () => true,
  usePresence: () => null,
}));
vi.mock('../api', () => ({
  chatKeys: { channels: (id: string) => ['chat', 'channels', id], members: (id: string) => ['chat', 'members', id] },
  chatApi: { members: async () => members, leave: () => leave() },
}));
vi.mock('../hooks', () => ({
  useDirectory: () => ({ data: { agents: [], users: [] } }),
  useLookup: () => ({ userName: () => 'Bartek', agentName: () => 'Tester' }),
}));

const channel = (over: Partial<ChannelSummary> = {}) =>
  ({ id: CH, kind: 'dm', name: '', topic: '', isMember: true, isDefault: false, memberCount: 2, archivedAt: null, notificationLevel: null, ...over }) as unknown as ChannelSummary;

const tab = (id: string, over: Partial<ChatConversationSummary> = {}) => ({ id, title: `Karta ${id}`, hidden: false, archivedAt: null, ...over }) as unknown as ChatConversationSummary;

const importMeta = (over: Partial<ChatConversationImport> = {}) =>
  ({
    source: 'claude_code',
    deviceId: 'd1',
    sessionId: 's1',
    title: 'Refaktor',
    projectPath: '~/hive',
    gitBranch: 'main',
    importedBy: 'u-me',
    importedAt: '2026-11-28T10:00:00.000Z',
    messageCount: 10,
    imported: 10,
    truncated: false,
    continuedAt: null,
    ...over,
  }) as ChatConversationImport;

const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const base = { title: 'Tester', agentId: null, tabs: null, imported: null, onHandoff: null };

beforeEach(() => {
  localStorage.clear();
  leave.mockClear();
  settings = {};
});
afterEach(cleanup);

describe('DmOptions (PLQ-465)', () => {
  it('a 1:1 DM with an agent: handoff, members without „add” (D14), privacy (D11), reply style, no runner (D65), and no leave', async () => {
    const onHandoff = vi.fn();
    wrap(<DmOptions {...base} channel={channel()} agentId="a1" onHandoff={onHandoff} />);
    fireEvent.click(screen.getByRole('button', { name: 'Zleć wykonanie…' }));
    expect(onHandoff).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Członkowie/ }));
    expect(await screen.findByText('Tester')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Dodaj/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Usuń/ })).toBeNull();
    expect(screen.getByText(/odpowiada tu jako gość/)).toBeTruthy();
    expect(screen.getByText(/Administratorzy widzą wyłącznie użycie i koszt/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Jak agent ma Ci odpowiadać' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Gdzie pracuje agent/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Opuść rozmowę' })).toBeNull();
  });

  it('a person DM has no agent sections', () => {
    wrap(<DmOptions {...base} channel={channel()} />);
    expect(screen.queryByRole('button', { name: 'Zleć wykonanie…' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Jak agent ma Ci odpowiadać' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Wygląd rozmowy' })).toBeTruthy();
  });

  it("reply style and appearance are the person's settings for every conversation: read-only with links to Settings (PLQ-603)", () => {
    settings = { agentReplyStyle: 'technical' };
    wrap(<DmOptions {...base} channel={channel()} agentId="a1" />);
    const reply = screen.getByRole('region', { name: 'Jak agent ma Ci odpowiadać' });
    expect(within(reply).getByText('Technicznie')).toBeTruthy();
    expect(within(reply).getByRole('link', { name: 'Zmień w Ustawieniach → Przegląd i profil' }).getAttribute('href')).toBe('/settings?tab=profile');
    expect(within(reply).queryByRole('combobox')).toBeNull();
    const look = screen.getByRole('region', { name: 'Wygląd rozmowy' });
    // the defaults when nothing is set
    expect(within(look).getByText('Płasko · Średni tekst · Komfortowo · Brak')).toBeTruthy();
    expect(within(look).getByRole('link', { name: 'Zmień w Ustawieniach → Wygląd' }).getAttribute('href')).toBe('/settings?tab=appearance');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('a group DM is left only after a confirmation', async () => {
    wrap(<DmOptions {...base} channel={channel({ kind: 'group_dm', memberCount: 3 })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Opuść rozmowę' }));
    expect(leave).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Opuścić rozmowę?' })).getByRole('button', { name: 'Opuść' }));
    await vi.waitFor(() => expect(leave).toHaveBeenCalled());
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/chat' }));
  });

  it('tabs: actions on the tab on screen, closed and archived tabs reopen', () => {
    const current = tab('c1');
    const closed = tab('c2', { hidden: true });
    const archived = tab('c3', { archivedAt: '2026-11-28T10:00:00.000Z', hidden: true });
    const list: ConversationList = { main: { unread: 0, mentions: 0, lastMessageAt: null, lastReadAt: null }, conversations: [current, closed, archived] };
    const tabs: DmTabsOptions = { list, current, canWrite: true, creating: false, onNew: vi.fn(), onSelect: vi.fn(), onClose: vi.fn(), onArchive: vi.fn(), onReopen: vi.fn() };
    wrap(<DmOptions {...base} channel={channel()} tabs={tabs} />);
    fireEvent.click(screen.getByRole('button', { name: /Karty rozmowy/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Zamknij kartę' }));
    expect(tabs.onClose).toHaveBeenCalledWith(current);
    fireEvent.click(screen.getByRole('button', { name: 'Archiwizuj' }));
    expect(tabs.onArchive).toHaveBeenCalledWith(current);
    fireEvent.click(screen.getByRole('button', { name: 'Otwórz ponownie „Karta c2”' }));
    expect(tabs.onReopen).toHaveBeenCalledWith(closed);
    fireEvent.click(screen.getByRole('button', { name: 'Przywróć „Karta c3”' }));
    expect(tabs.onReopen).toHaveBeenCalledWith(archived);
  });

  it('an imported conversation: read-only until the importer continues it (PLQ-436)', () => {
    const onContinue = vi.fn();
    const { unmount } = wrap(<DmOptions {...base} channel={channel()} imported={{ meta: importMeta(), mine: true, busy: false, onContinue }} />);
    expect(screen.getByText('Tylko podgląd')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Kontynuuj w Hive5' }));
    expect(onContinue).toHaveBeenCalled();
    unmount();
    wrap(<DmOptions {...base} channel={channel()} imported={{ meta: importMeta({ importedBy: 'u-2' }), mine: false, busy: false, onContinue }} />);
    expect(screen.queryByRole('button', { name: 'Kontynuuj w Hive5' })).toBeNull();
    expect(screen.getByText(/Kontynuować może osoba, która zaimportowała/)).toBeTruthy();
  });
});
