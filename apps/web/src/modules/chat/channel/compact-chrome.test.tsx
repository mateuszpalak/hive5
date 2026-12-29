import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { ChannelViewModel } from './channel-view-model';
import type { ChannelDialogsState } from './use-channel-ui';
import type { ConversationTabsState } from './use-conversation-tabs';

const compact = vi.hoisted(() => ({ on: false }));

const channelDocument = { label: 'Open document', hasContent: true, toggle: vi.fn() };
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useCompactChrome: () => compact.on,
  useBreadcrumbTail: () => {},
  useOwnPhoneHeader: () => {},
  useChannelDocument: () => channelDocument,
  ModuleSlot: () => null,
  TopBarStatus: ({ children }: { children: ReactNode }) => <div data-testid="topbar-status">{children}</div>,
  TopBarActions: ({ children }: { children: ReactNode }) => <div data-testid="topbar-actions">{children}</div>,
  TopBarSlot: ({ children }: { children: ReactNode }) => <div data-testid="topbar-center">{children}</div>,
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useRouter: () => ({ history: { canGoBack: () => false, back: vi.fn() } }) }));
vi.mock('../components/NotificationMenu', () => ({ useNotificationMenuItems: () => [] }));
vi.mock('../components/ProfileLink', () => ({ ChatProfileLink: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock('../profile-panel', () => ({ showChatProfile: vi.fn() }));
vi.mock('./ChannelIcon', () => ({ ChannelIcon: () => <span /> }));
vi.mock('../components/ConversationTabs', () => ({ ConversationTabs: () => <div data-testid="conversation-tabs" /> }));

import { ChannelHeader } from './ChannelHeader';
import { ChannelTabs } from './ChannelTabs';

const vm = {
  channel: { id: 'c1', name: 'guide', kind: 'dm', memberCount: 2, members: [], archivedAt: null, topic: null, projectId: null },
  me: 'u1',
  peer: null,
  agentPeer: null,
  grouped: false,
  direct: true,
  title: 'Guide',
  isMember: true,
  canWrite: true,
  peerStatus: null,
} as unknown as ChannelViewModel;
const dialogs = {} as ChannelDialogsState;
const tabs = { createTab: { isPending: false, mutate: vi.fn() }, updateTab: { mutate: vi.fn() } } as unknown as ConversationTabsState;

afterEach(() => {
  cleanup();
  compact.on = false;
});

describe('Guide window chrome (PLQ-800)', () => {
  it('the full app keeps the conversation header and the thread tabs', () => {
    render(
      <>
        <ChannelHeader vm={vm} dialogs={dialogs} />
        <ChannelTabs vm={vm} tabList={undefined} conversationId={null} tabs={tabs} />
      </>,
    );
    expect(screen.getByTestId('chat-header')).toBeTruthy();
    expect(screen.getByTestId('topbar-status').textContent).toContain('Guide');
    expect(screen.getAllByTestId('conversation-tabs')).toHaveLength(2);
  });

  it('opens the channel document from the "…" menu, and offers none in a direct message (PLQ-960)', () => {
    const channel = { ...vm, direct: false, peer: null, agentPeer: null, channel: { ...vm.channel, kind: 'public' } } as unknown as typeof vm;
    const labels = () => screen.getAllByRole('menuitem').map((row) => row.textContent);
    render(<ChannelHeader vm={channel} dialogs={dialogs} />);
    fireEvent.click(screen.getAllByTestId('chat-header-menu')[0]!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open document' }));
    expect(channelDocument.toggle).toHaveBeenCalledTimes(1);
    cleanup();
    render(<ChannelHeader vm={vm} dialogs={dialogs} />);
    fireEvent.click(screen.getAllByTestId('chat-header-menu')[0]!);
    expect(labels()).not.toContain('Open document');
  });

  it('the Guide window shows no conversation header and no thread tabs', () => {
    compact.on = true;
    const { container } = render(
      <>
        <ChannelHeader vm={vm} dialogs={dialogs} />
        <ChannelTabs vm={vm} tabList={undefined} conversationId={null} tabs={tabs} />
      </>,
    );
    expect(container.innerHTML).toBe('');
  });
});
