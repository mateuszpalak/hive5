import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatMessage, Directory } from '../types';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/plain-text')),
  ...(await vi.importActual<object>('@/lib/composer-tokens')),
  useSession: () => ({ user: { id: 'me', name: 'Ala' }, org: { id: 'o1' }, settings: {}, updateSettings: vi.fn() }),
  useServerCapability: () => false,
  ModuleSlot: () => null,
  HandoffButton: () => null,
  DeviceWaitNotice: () => null,
  systemMessageBody: (m: { body: string }) => m.body,
  ws: { sendTyping: vi.fn() },
  platform: { isNative: false },
  api: { get: vi.fn(async () => ({})) },
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

import { makeLookup } from '../format';
import { MessageList } from './MessageList';
import type { MessageActions } from './MessageItem';

afterEach(cleanup);

const noop = () => {};
const actions: MessageActions = { onReact: noop, onEdit: async () => {}, onDelete: noop, onCreateTask: noop, onSaveKnowledge: noop, onCopyLink: noop, onCancelAgent: noop, onReply: noop };
const directory: Directory = { users: [{ id: 'ola', name: 'Ola Nowak', email: '', avatarUrl: null }], agents: [] };
const lookup = makeLookup(directory);
const msg = (id: string, at: string): ChatMessage => ({
  id,
  channelId: 'c1',
  threadId: null,
  author: { kind: 'user', id: 'ola' },
  body: id,
  mentions: [],
  reactions: [],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: at,
});

describe('MessageList day groups (PLQ-625)', () => {
  it("puts each day's sticky label inside that day's own block, so labels scrolled past never pile up", () => {
    const messages = [msg('a', '2026-12-07T10:00:00'), msg('b', '2026-12-07T10:05:00'), msg('c', '2026-12-08T09:00:00'), msg('d', '2026-12-09T09:00:00'), msg('e', '2026-12-09T09:01:00')];
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MessageList messages={messages} lookup={lookup} directory={directory} actions={actions} canWrite canModerate={false} lastReadAt="2026-12-09T08:00:00" resetKey="c1" />
      </QueryClientProvider>,
    );
    const groups = [...container.querySelectorAll<HTMLElement>('[data-chat-day-group]')];
    expect(groups).toHaveLength(3);
    for (const group of groups) {
      // the sticky label is the first child of its day: its containing block ends where the day ends
      expect(group.firstElementChild?.hasAttribute('data-chat-day')).toBe(true);
      expect(group.querySelectorAll('[data-chat-day]')).toHaveLength(1);
    }
    const ids = (g: HTMLElement) => [...g.querySelectorAll('[data-message-id]')].map((n) => n.getAttribute('data-message-id'));
    expect(groups.map(ids)).toEqual([['a', 'b'], ['c'], ['d', 'e']]);
    // the "New" divider stays inside its day, right before the first unread message
    const unread = groups[2]!.querySelector('[role="separator"]');
    expect(unread?.nextElementSibling?.getAttribute('data-message-id')).toBe('d');
  });
});
