import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChatMessage, Directory } from '../types';

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/plain-text')),
  ...(await vi.importActual<object>('@/lib/composer-tokens')),
  useSession: () => ({ user: { id: 'me', name: 'Ala' }, org: { id: 'o1' }, settings: {} }),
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

import { buildRows, makeLookup } from '../format';
import { chatFrameProps } from '../appearance/appearance';
import { MessageItem, type MessageActions } from './MessageItem';

afterEach(cleanup);

const noop = () => {};
const actions: MessageActions = { onReact: noop, onEdit: async () => {}, onDelete: noop, onCreateTask: noop, onSaveKnowledge: noop, onCopyLink: noop, onCancelAgent: noop, onReply: noop };
const directory: Directory = {
  users: [
    { id: 'me', name: 'Ala', email: '', avatarUrl: null },
    { id: 'ola', name: 'Ola Nowak', email: '', avatarUrl: null },
  ],
  agents: [{ id: 'bee', slug: 'bug-triager', name: 'Bug Triager', avatar: null, role: 'Agent', status: 'working' }],
};
const lookup = makeLookup(directory);
const at = (min: number) => new Date(Date.UTC(2026, 11, 4, 10, min)).toISOString();
const msg = (id: string, author: ChatMessage['author'], body: string, min: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  channelId: 'c1',
  threadId: null,
  author,
  body,
  mentions: [],
  reactions: [],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: at(min),
  ...extra,
});

function renderList(messages: ChatMessage[]) {
  const frame = chatFrameProps({ layout: 'bubbles', textSize: 'm', density: 'comfortable', wallpaper: 'none' });
  const rows = buildRows(messages, { now: new Date(at(30)) });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <div {...frame}>
        {rows.map((r) =>
          r.type === 'message' ? <MessageItem key={r.key} message={r.message} compact={r.compact} lookup={lookup} directory={directory} actions={actions} canWrite canModerate={false} /> : null,
        )}
      </div>
    </QueryClientProvider>,
  );
}

const row = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;

describe('MessageItem grouping (D70)', () => {
  it('shows avatar, name and time only on the first message of a group; the rest show their time on hover', () => {
    const { container } = renderList([
      msg('o1', { kind: 'user', id: 'ola' }, 'Hej', 0),
      msg('o2', { kind: 'user', id: 'ola' }, 'Masz chwilę?', 1),
      msg('m1', { kind: 'user', id: 'me' }, 'Jasne', 2),
      msg('m2', { kind: 'user', id: 'me' }, 'Już patrzę', 2),
      msg('o3', { kind: 'user', id: 'ola' }, 'Dzięki', 20),
    ]);
    const first = row(container, 'o1');
    expect(first.hasAttribute('data-grouped')).toBe(false);
    expect(first.querySelector('[data-chat-part="header"]')?.textContent).toContain('Ola Nowak');
    const second = row(container, 'o2');
    expect(second.hasAttribute('data-grouped')).toBe(true);
    expect(second.querySelector('[data-chat-part="header"]')).toBeNull();
    // the grouped row keeps its time for hover in the avatar column
    expect(second.querySelector('[data-chat-part="avatar"]')?.textContent).toMatch(/\d{1,2}:\d{2}/);
    // my own messages: right side, the grouped one has its hover time next to the bubble
    expect(row(container, 'm1').hasAttribute('data-mine')).toBe(true);
    expect(row(container, 'm1').querySelector('[data-chat-part="hover-time"]')).toBeNull();
    expect(row(container, 'm2').querySelector('[data-chat-part="bubble"] [data-chat-part="hover-time"]')).toBeTruthy();
    // a gap longer than the grouping window starts a new group
    expect(row(container, 'o3').hasAttribute('data-grouped')).toBe(false);
  });

  it('puts the hover actions on the bubble, so they float at its corner', () => {
    const { container } = renderList([msg('o1', { kind: 'user', id: 'ola' }, 'Hej', 0)]);
    const tools = row(container, 'o1').querySelector('[data-chat-part="tools"]');
    expect(tools?.parentElement?.getAttribute('data-chat-part')).toBe('bubble');
  });

  it('an agent still working shows a shimmering status word and a moving bee; a grouped one gets its small bee', () => {
    const { container } = renderList([
      msg('a1', { kind: 'agent', id: 'bee' }, '', 0, { metadata: { streaming: true } }),
      msg('a2', { kind: 'agent', id: 'bee' }, 'Piszę', 1, { metadata: { streaming: true } }),
      msg('a3', { kind: 'agent', id: 'bee' }, '', 2, { metadata: { streaming: true } }),
    ]);
    const working = row(container, 'a1').querySelector('[data-testid="agent-working"]')!;
    expect(working.textContent).toBe('Pracuje…');
    expect(working.querySelector('.text-shimmer')).toBeTruthy();
    expect(row(container, 'a1').querySelector('[data-mood="working"]')).toBeTruthy();
    expect(row(container, 'a2').querySelector('[data-testid="agent-working"]')?.textContent).toBe('Pisze…');
    // grouped: no avatar column, so the status word carries the agent's small bee
    expect(row(container, 'a3').querySelector('[data-testid="agent-working"] img, [data-testid="agent-working"] [role="img"]')).toBeTruthy();
  });
});
