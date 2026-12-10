import { describe, expect, it } from 'vitest';
import {
  chatAgentRatingsResponseSchema,
  chatAttachmentListPageSchema,
  chatConversationListSchema,
  chatDecisionTokensResponseSchema,
  chatDirectoryResponseSchema,
  chatReminderListSchema,
  chatThreadSchema,
} from './chat.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const AT = '2026-12-10T10:00:00.000Z';

const message = {
  id: ID,
  channelId: ID,
  threadId: null,
  author: { kind: 'user', id: ID },
  body: 'hi',
  mentions: [],
  reactions: [],
  attachments: [],
  replyCount: 0,
  metadata: {},
  editedAt: null,
  deletedAt: null,
  createdAt: AT,
  lastReplyAt: null,
};

describe('chat response schemas', () => {
  it('accepts the directory and drops a broken agent status line', () => {
    const r = chatDirectoryResponseSchema.parse({
      users: [{ id: ID, name: 'Ala', email: 'ala@example.com', avatarUrl: null, statusEmoji: null, statusText: '', statusExpiresAt: null }],
      agents: [{ id: ID, slug: 'scout', name: 'Scout', avatar: null, role: 'helper', status: 'idle', skills: [], statusLine: { text: 1 } }],
    });
    expect(r.agents[0]?.statusLine).toBeUndefined();
  });

  it('reads a thread with its subscription', () => {
    const r = chatThreadSchema.parse({ root: message, replies: [message], subscription: { state: 'following', explicit: true } });
    expect(r.subscription).toEqual({ state: 'following', explicit: true });
    expect(chatThreadSchema.safeParse({ root: message }).success).toBe(false);
  });

  it('turns an attachment author without an id into the system', () => {
    const item = {
      attachment: { id: ID, name: 'a.png', mimeType: 'image/png', size: 1, url: '/x' },
      kind: 'sticker',
      messageId: ID,
      threadId: null,
      channel: { id: ID, name: 'general', kind: 'public' },
      author: { kind: 'user', id: '' },
      postedAt: AT,
    };
    const r = chatAttachmentListPageSchema.parse({ attachments: [item], hasMore: false });
    expect(r.attachments[0]?.author).toEqual({ kind: 'system' });
    expect(r.attachments[0]?.kind).toBe('other');
  });

  it('keeps only known ratings and decision scopes', () => {
    expect(chatAgentRatingsResponseSchema.parse({ ratings: { [ID]: 'up', x: 'meh' } }).ratings).toEqual({ [ID]: 'up' });
    const token = { id: ID, name: 'ci', scopes: ['decisions:ask', 'other'], channelId: null, channelName: null, createdAt: AT, lastUsedAt: null, expiresAt: AT };
    expect(chatDecisionTokensResponseSchema.parse({ tokens: [token] }).tokens[0]?.scopes).toEqual(['decisions:ask']);
  });

  it('reads reminders with message and note targets', () => {
    const base = { id: ID, orgId: ID, userId: ID, note: '', remindAt: AT, status: 'pending', snoozeCount: 0, firedAt: null, completedAt: null, createdAt: AT, updatedAt: AT, preview: null };
    const r = chatReminderListSchema.parse({
      reminders: [
        { ...base, target: { kind: 'message', channelId: ID, messageId: ID, threadId: null } },
        { ...base, target: { kind: 'note' } },
      ],
      summary: { due: 0, next: null },
    });
    expect(r.reminders.map((x) => x.target.kind)).toEqual(['message', 'note']);
  });

  it('drops a broken conversation import', () => {
    const conversation = {
      id: ID,
      channelId: ID,
      title: 'Plan',
      titleSource: 'auto',
      createdBy: ID,
      createdAt: AT,
      lastMessageAt: null,
      archivedAt: null,
      import: { source: 'claude_code' },
      hidden: false,
      lastReadAt: null,
      unread: 0,
      mentions: 0,
    };
    const r = chatConversationListSchema.parse({ main: { unread: 0, mentions: 0, lastMessageAt: null, lastReadAt: null }, conversations: [conversation] });
    expect(r.conversations[0]?.import).toBeUndefined();
  });
});
