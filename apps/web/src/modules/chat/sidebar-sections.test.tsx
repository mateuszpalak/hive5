import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { SidebarGroup } from '@hive/contracts';
import type { ChannelSummary } from './types';

let channels: Partial<ChannelSummary>[] = [];
let filter = 'all';
const setFilter = vi.fn();
vi.mock('./hooks', () => ({
  useChannels: () => ({ data: channels, isLoading: false }),
  useDirectory: () => ({ data: { users: [], agents: [] } }),
  useLookup: () => ({ user: () => null, agent: () => null }),
}));
vi.mock('./reminders/hooks', () => ({ useReminderSummary: () => ({ data: { due: 0 } }) }));
vi.mock('./store', () => ({ openChatDialog: vi.fn() }));
vi.mock('./format', async (orig) => ({ ...(await orig<typeof import('./format')>()), channelTitle: (c: ChannelSummary) => c.name }));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname: '/dashboard' } }),
}));
let groups: SidebarGroup[] = [];
let collapsed: string[] = [];
const setGroups = vi.fn((next: SidebarGroup[] | ((cur: SidebarGroup[]) => SidebarGroup[])) => {
  groups = typeof next === 'function' ? next(groups) : next;
});
vi.mock('@/shell', async () => {
  const parts = await import('@/app/sidebar-parts');
  const tree = await import('@/app/SidebarTree');
  const logic = await import('@/app/sidebar-groups');
  return {
    ...(await vi.importActual<object>('@/lib/i18n')),
    ...parts,
    ...tree,
    ...logic,
    useSidebarGroups: () => ({
      layout: { scope: 'channels', groups, collapsed, source: groups.length ? 'personal' : 'none', orgDefault: null },
      groups,
      isCollapsed: (id: string) => collapsed.includes(id),
      setCollapsed: (id: string, v: boolean) => (collapsed = v ? [...collapsed, id] : collapsed.filter((c) => c !== id)),
      setGroups,
      resetToDefault: vi.fn(),
      publishDefault: vi.fn(),
      canPublish: false,
    }),
    moduleMenuItems: () => [],
    usePresence: () => 'offline',
    usePinnedAgents: () => ({ pinned: [], isPinned: () => false, setPinned: vi.fn() }),
    useAgentList: () => ({ data: [] }),
    pinAgentMenuItem: () => ({ label: 'Przypnij', onSelect: vi.fn() }),
    useSession: () => ({ project: null, user: { id: 'me' } }),
    useSidebarFilter: () => [filter, setFilter],
  };
});

import { ChannelsSection, DirectMessagesSection, UnreadSection } from './Sidebar';
import { HomeChannelsSection } from './home-blocks';

const ch = (name: string, patch: Partial<ChannelSummary> = {}): Partial<ChannelSummary> => ({
  id: name,
  name,
  kind: 'public',
  isDefault: false,
  unread: 0,
  mentions: 0,
  lastMessageAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  projectId: null,
  ...patch,
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  filter = 'all';
  setFilter.mockReset();
  groups = [];
  collapsed = [];
  setGroups.mockClear();
});

const agentDm = (name: string, patch: Partial<ChannelSummary> = {}) =>
  ch(name, {
    kind: 'dm',
    members: [
      { kind: 'user', id: 'me' },
      { kind: 'agent', id: `a-${name}` },
    ],
    ...patch,
  } as Partial<ChannelSummary>);

describe('chat sidebar sections', () => {
  it('keeps unread conversations in their own lists, bold with a count (PLQ-719)', () => {
    channels = [ch('ogólny'), ch('auto', { unread: 3 }), ch('Bartek', { kind: 'dm', unread: 2 }), ch('Cezary', { kind: 'dm' })];
    render(
      <>
        <ChannelsSection />
        <DirectMessagesSection />
      </>,
    );
    expect(screen.queryByText('Nieprzeczytane')).toBeNull();
    expect(screen.getAllByText('auto')).toHaveLength(1);
    expect(screen.getByText('auto').className).toContain('font-semibold');
    expect(screen.getByRole('treeitem', { name: 'auto' }).textContent).toContain('3');
    expect(screen.getAllByText('Bartek')).toHaveLength(1);
    expect(screen.getByText('Bartek').closest('button')?.textContent).toContain('2');
    expect(screen.getByText('Cezary')).toBeTruthy();
  });

  it('Home keeps a channel with unread messages in its Channels block (PLQ-719)', () => {
    channels = [...Array.from({ length: 8 }, (_, i) => ch(`kanal-${i}`)), ch('zzz-auto', { unread: 3 })];
    render(<HomeChannelsSection />);
    const row = screen.getByText('zzz-auto').closest('button');
    expect(row?.textContent).toContain('3');
    expect(screen.getByText('zzz-auto').parentElement?.className).toContain('font-medium');
    expect(screen.queryByText('kanal-7')).toBeNull();
  });

  it('keeps an unread channel visible past the „+N więcej” cut', () => {
    channels = [...Array.from({ length: 11 }, (_, i) => ch(`kanal-${String(i).padStart(2, '0')}`)), ch('zzz-nowy', { unread: 1 })];
    render(<ChannelsSection />);
    expect(screen.queryByText('kanal-07')).toBeNull();
    expect(screen.getByText('zzz-nowy')).toBeTruthy();
  });

  it('has no separate „Nieprzeczytane” block under „Wszystkie”: unread stays in its list (PLQ-719)', () => {
    channels = [ch('auto', { unread: 3 })];
    render(<UnreadSection />);
    expect(screen.queryByText('Nieprzeczytane')).toBeNull();
    expect(screen.queryByText('auto')).toBeNull();
  });

  it('collapses a long channel list into „+N więcej” and expands it', () => {
    channels = Array.from({ length: 11 }, (_, i) => ch(`kanal-${String(i).padStart(2, '0')}`));
    render(<ChannelsSection />);
    expect(screen.queryByText('kanal-07')).toBeNull();
    fireEvent.click(screen.getByText('+6 więcej'));
    expect(screen.getByText('kanal-07')).toBeTruthy();
    expect(screen.getByText('Pokaż mniej')).toBeTruthy();
  });

  describe('channel categories (U8)', () => {
    it('lists categories as tree groups above the uncategorized „Kanały”', () => {
      channels = [ch('ogólny'), ch('alfa'), ch('beta'), ch('incydent-1')];
      groups = [
        { id: 'proj', name: 'Projekty', items: ['beta', 'alfa', 'gone'] },
        { id: 'inc', name: 'Incydenty', items: ['incydent-1'] },
      ];
      render(<ChannelsSection />);
      expect(screen.getByRole('tree', { name: 'Kanały' })).toBeTruthy();
      const heads = screen.getAllByRole('treeitem').filter((el) => el.getAttribute('aria-level') === '1');
      expect(heads.map((h) => h.getAttribute('aria-label'))).toEqual(['Projekty', 'Incydenty', 'Kanały']);
      const proj = within(heads[0]!)
        .getAllByRole('treeitem')
        .map((r) => r.getAttribute('aria-label'));
      expect(proj).toEqual(['beta', 'alfa']);
      expect(
        within(heads[2]!)
          .getAllByRole('treeitem')
          .map((r) => r.getAttribute('aria-label')),
      ).toEqual(['ogólny']);
    });

    it('a collapsed category hides its channels and counts the unread ones', () => {
      channels = [ch('alfa', { unread: 2 }), ch('beta', { unread: 1 }), ch('gamma')];
      groups = [{ id: 'proj', name: 'Projekty', items: ['alfa', 'beta', 'gamma'] }];
      collapsed = ['proj'];
      render(<ChannelsSection />);
      const head = screen.getByRole('treeitem', { name: 'Projekty, 2 nieprzeczytane kanały' });
      expect(head.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText('gamma')).toBeNull();
    });

    it('moves a channel to a category from the row menu (keyboard alternative to dragging)', () => {
      channels = [ch('ogólny'), ch('alfa')];
      groups = [{ id: 'proj', name: 'Projekty', items: ['alfa'] }];
      render(<ChannelsSection />);
      fireEvent.click(screen.getByRole('button', { name: 'Opcje: ogólny' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Projekty' }));
      expect(groups).toEqual([{ id: 'proj', name: 'Projekty', items: ['alfa', 'ogólny'] }]);
    });

    it('walks the tree with the arrow keys and collapses with ←', () => {
      channels = [ch('ogólny'), ch('alfa')];
      groups = [{ id: 'proj', name: 'Projekty', items: ['alfa'] }];
      render(<ChannelsSection />);
      const head = screen.getByRole('treeitem', { name: 'Projekty' });
      expect(head.tabIndex).toBe(0);
      head.focus();
      fireEvent.keyDown(head, { key: 'ArrowDown' });
      expect(document.activeElement?.getAttribute('aria-label')).toBe('alfa');
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(head);
      fireEvent.keyDown(head, { key: 'ArrowLeft' });
      expect(collapsed).toEqual(['proj']);
    });

    it('creates a category from „Przenieś do kategorii…” and names it in place', () => {
      channels = [ch('alfa')];
      render(<ChannelsSection />);
      fireEvent.click(screen.getByRole('button', { name: 'Opcje: alfa' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Nowa kategoria…' }));
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({ name: 'Nowa kategoria', items: ['alfa'] });
    });
  });

  describe('sidebar filters', () => {
    it('„Nieprzeczytane” lists only conversations with something new', () => {
      filter = 'unread';
      channels = [ch('ogólny'), ch('auto', { unread: 3 }), ch('Bartek', { kind: 'dm', unread: 2 })];
      render(<UnreadSection />);
      expect(screen.getByText('auto')).toBeTruthy();
      expect(screen.getByText('Bartek')).toBeTruthy();
      expect(screen.queryByText('ogólny')).toBeNull();
    });

    it('shows an empty state with a way back when nothing is unread', () => {
      filter = 'unread';
      channels = [ch('ogólny')];
      render(<UnreadSection />);
      expect(screen.getByText(/Brak nieprzeczytanych/)).toBeTruthy();
      fireEvent.click(screen.getByText('Pokaż wszystkie rozmowy'));
      expect(setFilter).toHaveBeenCalledWith('all');
    });

    it('„Wzmianki” keeps only conversations where I am tagged', () => {
      filter = 'mentions';
      channels = [ch('auto', { unread: 3 }), ch('release', { unread: 1, mentions: 1 })];
      render(<UnreadSection />);
      expect(screen.getByText('Wzmianki')).toBeTruthy();
      expect(screen.getByText('release')).toBeTruthy();
      expect(screen.queryByText('auto')).toBeNull();
    });

    it('„DM” shows every direct message, no „+N więcej”', () => {
      filter = 'dm';
      channels = [ch('auto', { unread: 3 }), ...Array.from({ length: 9 }, (_, i) => ch(`osoba-${i}`, { kind: 'dm' }))];
      render(<DirectMessagesSection />);
      expect(screen.queryByText('auto')).toBeNull();
      expect(screen.getByText('osoba-8')).toBeTruthy();
      expect(screen.queryByText(/więcej/)).toBeNull();
    });

    it('„Agenty” narrows the messages to conversations with agents', () => {
      filter = 'agents';
      channels = [ch('Bartek', { kind: 'dm' }), agentDm('Pszczoła')];
      render(<DirectMessagesSection />);
      expect(screen.getByText('Pszczoła')).toBeTruthy();
      expect(screen.queryByText('Bartek')).toBeNull();
    });
  });
});
