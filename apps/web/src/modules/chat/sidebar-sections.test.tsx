import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ChannelSummary } from './types';

let channels: Partial<ChannelSummary>[] = [];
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
vi.mock('@/shell', async () => {
  const parts = await import('@/app/sidebar-parts');
  return { ...parts, moduleMenuItems: () => [], usePresence: () => 'offline', useSession: () => ({ project: null, user: { id: 'me' } }) };
});

import { ChannelsSection, DirectMessagesSection, UnreadSection } from './Sidebar';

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
});

describe('chat sidebar sections', () => {
  it('pins unread conversations on top and leaves them out of their lists', () => {
    channels = [ch('ogólny'), ch('auto', { unread: 3 }), ch('Bartek', { kind: 'dm', unread: 2 }), ch('Cezary', { kind: 'dm' })];
    render(
      <>
        <UnreadSection />
        <ChannelsSection />
        <DirectMessagesSection />
      </>,
    );
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names.indexOf('Bartek2')).toBeLessThan(names.indexOf('ogólny'));
    expect(screen.getByText('Nieprzeczytane')).toBeTruthy();
    expect(screen.getAllByText('auto')).toHaveLength(1);
    expect(screen.getAllByText('Bartek')).toHaveLength(1);
    expect(screen.getByText('Cezary')).toBeTruthy();
  });

  it('hides „Nieprzeczytane” when everything is read', () => {
    channels = [ch('ogólny')];
    render(<UnreadSection />);
    expect(screen.queryByText('Nieprzeczytane')).toBeNull();
  });

  it('collapses a long channel list into „+N więcej” and expands it', () => {
    channels = Array.from({ length: 11 }, (_, i) => ch(`kanal-${String(i).padStart(2, '0')}`));
    render(<ChannelsSection />);
    expect(screen.queryByText('kanal-07')).toBeNull();
    fireEvent.click(screen.getByText('+6 więcej'));
    expect(screen.getByText('kanal-07')).toBeTruthy();
    expect(screen.getByText('Pokaż mniej')).toBeTruthy();
  });
});
