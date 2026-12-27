import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { chatKeys } from './api';
import { applyMessage, patchMessage, removeMessage, toggleReactionLocal, upsertInList, type MessagesData } from './cache';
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

  it('copies only the page that holds the patched message', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { structuralSharing: false } } });
    const tab = chatKeys.messages('c');
    const otherTab = chatKeys.messages('c', 'other');
    const newest = { messages: [msg('b', '2026-01-01T00:00:02Z'), msg('c1', '2026-01-01T00:00:03Z')], hasMore: true };
    const older = { messages: [msg('a', '2026-01-01T00:00:01Z')], hasMore: false };
    const before: MessagesData = { pages: [newest, older], pageParams: [undefined, 'a'] };
    const untouched: MessagesData = { pages: [{ messages: [msg('x', '2026-01-01T00:00:01Z')], hasMore: false }], pageParams: [undefined] };
    qc.setQueryData(tab, before);
    qc.setQueryData(otherTab, untouched);

    patchMessage(qc, 'c', 'b', (m) => ({ ...m, body: 'streamed' }));
    const after = qc.getQueryData<MessagesData>(tab)!;
    expect(after).not.toBe(before);
    expect(after.pages[0]).not.toBe(newest);
    expect(after.pages[0]!.messages[0]!.body).toBe('streamed');
    expect(after.pages[0]!.messages[1]).toBe(newest.messages[1]);
    expect(after.pages[1]).toBe(older);
    expect(newest.messages[0]!.body).toBe('b');
    expect(qc.getQueryData(otherTab)).toBe(untouched);

    patchMessage(qc, 'c', 'missing', (m) => ({ ...m, body: 'never' }));
    expect(qc.getQueryData(tab)).toBe(after);
    patchMessage(qc, 'c', 'b', (m) => m);
    expect(qc.getQueryData(tab)).toBe(after);

    removeMessage(qc, 'c', 'a', null);
    const removed = qc.getQueryData<MessagesData>(tab)!;
    expect(removed.pages[0]).toBe(after.pages[0]);
    expect(removed.pages[1]!.messages).toEqual([]);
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
