import { describe, expect, it } from 'vitest';
import { chatPreviewText, MAX_PINNED_AGENTS, pinAgentPatch, pinnedAgentsOf, pinnedAgentsSchema } from './chat-sidebar.ts';
import { chatChannelSchema } from './api-responses.ts';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '44444444-4444-4444-8444-444444444444';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';

describe('chatPreviewText', () => {
  it('turns markdown and mentions into one plain line', () => {
    expect(chatPreviewText('## Plan\n\n**Ship** it, @[Bob Nowak](user:22222222-2222-4222-8222-222222222222)\n- [docs](https://x.test)')).toBe('Plan Ship it, @Bob Nowak docs');
  });
  it('cuts long text with an ellipsis, counting characters, not code units', () => {
    const cut = chatPreviewText('🐝'.repeat(200), 10);
    expect(Array.from(cut)).toHaveLength(10);
    expect(cut.endsWith('…')).toBe(true);
    expect(chatPreviewText('short', 10)).toBe('short');
  });
});

describe('pinned agents', () => {
  it('reads the pins of one org, tolerating a missing or odd value', () => {
    expect(pinnedAgentsOf(undefined, ORG)).toEqual([]);
    expect(pinnedAgentsOf({ pinnedAgents: { [ORG]: [A, B] } }, ORG)).toEqual([A, B]);
    expect(pinnedAgentsOf({ pinnedAgents: { [ORG]: 'x' as never } }, ORG)).toEqual([]);
  });
  it('pins at the end, unpins, keeps other orgs and drops an emptied org', () => {
    const s = { pinnedAgents: { [OTHER]: [B] } };
    const pinned = pinAgentPatch(s, ORG, A, true);
    expect(pinned).toEqual({ pinnedAgents: { [OTHER]: [B], [ORG]: [A] } });
    expect(pinAgentPatch(pinned, ORG, B, true).pinnedAgents[ORG]).toEqual([A, B]);
    expect(pinAgentPatch(pinned, ORG, A, true).pinnedAgents[ORG]).toEqual([A]);
    expect(pinAgentPatch(pinned, ORG, A, false)).toEqual({ pinnedAgents: { [OTHER]: [B] } });
  });
  it('keeps at most MAX_PINNED_AGENTS, dropping the oldest', () => {
    const ids = Array.from({ length: MAX_PINNED_AGENTS }, (_, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`);
    const next = pinAgentPatch({ pinnedAgents: { [ORG]: ids } }, ORG, A, true).pinnedAgents[ORG]!;
    expect(next).toHaveLength(MAX_PINNED_AGENTS);
    expect(next[0]).toBe(ids[1]);
    expect(next.at(-1)).toBe(A);
    expect(pinnedAgentsSchema.safeParse({ [ORG]: next }).success).toBe(true);
    expect(pinnedAgentsSchema.safeParse({ [ORG]: [...next, B] }).success).toBe(false);
  });
});

describe('chatChannelSchema lastMessage', () => {
  const base = {
    id: ORG,
    orgId: ORG,
    projectId: null,
    kind: 'public',
    name: 'general',
    topic: '',
    createdBy: A,
    createdAt: '2026-12-04T10:00:00.000Z',
    archivedAt: null,
    isDefault: false,
    isMember: true,
    myRole: 'member',
    lastReadAt: null,
    unread: 0,
    mentions: 0,
    lastMessageAt: null,
    memberCount: 1,
  };
  it('keeps a valid preview and drops one it cannot read instead of failing the list', () => {
    const lastMessage = { id: B, author: { kind: 'agent', id: A }, text: 'Done', attachments: 0, createdAt: '2026-12-04T10:00:00.000Z' };
    expect(chatChannelSchema.parse({ ...base, lastMessage }).lastMessage).toEqual(lastMessage);
    expect(chatChannelSchema.parse({ ...base, lastMessage: null }).lastMessage).toBeNull();
    expect(chatChannelSchema.parse({ ...base, lastMessage: { text: 5 } }).lastMessage).toBeUndefined();
    expect(chatChannelSchema.parse(base).lastMessage).toBeUndefined();
  });
});
