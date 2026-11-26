import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { chatKeys } from './api';
import { applyMessage, removeMessage, toggleReactionLocal, upsertInList, type MessagesData } from './cache';
import type { ChatMessage, ThreadData } from './types';

function msg(id: string, at: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    channelId: 'c',
    threadId: null,
    author: { kind: 'user', id: 'u' },
    body: id,
    mentions: [],
    reactions: [],
    attachments: [],
    replyCount: 0,
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: at,
    ...extra,
  };
}

describe('upsertInList', () => {
  it('replaces the optimistic twin by clientId and keeps order', () => {
    const pending = msg('pending-1', '2026-01-01T00:00:02Z', { pending: true, metadata: { clientId: 'k' } });
    const list = [msg('a', '2026-01-01T00:00:01Z'), pending];
    const real = msg('real', '2026-01-01T00:00:03Z', { metadata: { clientId: 'k' } });
    const out = upsertInList(list, real);
    expect(out.map((m) => m.id)).toEqual(['a', 'real']);
    // the WS echo of the same message is idempotent
    expect(upsertInList(out, real).map((m) => m.id)).toEqual(['a', 'real']);
  });
});

describe('cache updates', () => {
  it('routes thread replies to the thread cache and top-level messages to the channel', () => {
    const qc = new QueryClient();
    qc.setQueryData<MessagesData>(chatKeys.messages('c'), { pages: [{ messages: [msg('a', '2026-01-01T00:00:01Z')], hasMore: false }], pageParams: [undefined] });
    qc.setQueryData<ThreadData>(chatKeys.thread('a'), { root: msg('a', '2026-01-01T00:00:01Z'), replies: [] });
    applyMessage(qc, msg('r1', '2026-01-01T00:00:05Z', { threadId: 'a' }));
    applyMessage(qc, msg('b', '2026-01-01T00:00:06Z'));
    expect(qc.getQueryData<MessagesData>(chatKeys.messages('c'))!.pages[0]!.messages.map((m) => m.id)).toEqual(['a', 'b']);
    expect(qc.getQueryData<ThreadData>(chatKeys.thread('a'))!.replies.map((m) => m.id)).toEqual(['r1']);

    removeMessage(qc, 'c', 'r1', 'a');
    expect(qc.getQueryData<ThreadData>(chatKeys.thread('a'))!.replies).toEqual([]);
    removeMessage(qc, 'c', 'b', null);
    expect(qc.getQueryData<MessagesData>(chatKeys.messages('c'))!.pages[0]!.messages.map((m) => m.id)).toEqual(['a']);
  });

  it('toggles reactions locally', () => {
    let r = toggleReactionLocal([], '👍', 'u1');
    r = toggleReactionLocal(r, '👍', 'u2');
    expect(r).toEqual([{ emoji: '👍', userIds: ['u1', 'u2'] }]);
    r = toggleReactionLocal(r, '👍', 'u1');
    r = toggleReactionLocal(r, '👍', 'u2');
    expect(r).toEqual([]);
  });
});
