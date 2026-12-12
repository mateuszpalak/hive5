import { describe, expect, it } from 'vitest';
import { GROUP, adjacentUnread, channelIdFromPath, groupItems, rankPalette, sidebarOrder, type PaletteItem, type UnreadChannelLike } from './palette';

const item = (key: string, label: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({ key, kind: 'channel', label, group: GROUP.channels, to: `/chat/${key}`, ...extra });

describe('rankPalette', () => {
  const items: PaletteItem[] = [
    item('c1', 'ogólny'),
    item('c2', 'ogłoszenia', { unread: 3 }),
    item('c3', 'frontend'),
    item('a1', 'Recenzent', { kind: 'agent', group: GROUP.agents, to: '/agents/a1', keywords: ['reviewer'] }),
    item('p1', 'Zadania', { kind: 'page', group: GROUP.pages, to: '/tasks' }),
    item('cmd', 'Skróty klawiaturowe', { kind: 'command', group: GROUP.commands, to: undefined }),
  ];

  it('finds items without diacritics and groups them by kind', () => {
    const groups = rankPalette('ogl', items, []);
    expect(groups[0]!.heading).toBe(GROUP.channels);
    expect(groups[0]!.items.map((i) => i.label)).toEqual(['ogłoszenia', 'ogólny']);
    expect(rankPalette('reviewer', items, [])[0]!.items[0]!.label).toBe('Recenzent');
  });

  it('boosts recently opened items', () => {
    const without = rankPalette('o', items, []);
    expect(without[0]!.items[0]!.label).toBe('ogłoszenia');
    const withRecent = rankPalette('o', items, [{ to: '/chat/c1', at: 1 }]);
    expect(withRecent[0]!.items[0]!.label).toBe('ogólny');
  });

  it('keeps server-ranked hits that do not match the label and dedupes by path', () => {
    const hits = [
      item('t1', 'Naprawić logowanie', { kind: 'task', group: GROUP.tasks, to: '/tasks/t1', serverRanked: true }),
      item('t1b', 'Naprawić logowanie (kopia)', { kind: 'task', group: GROUP.tasks, to: '/tasks/t1', serverRanked: true }),
    ];
    const groups = rankPalette('auth', hits, []);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.items).toHaveLength(1);
  });

  it('keeps pages that differ only in the query string, such as settings tabs (PLQ-682)', () => {
    const pages = [
      item('s1', 'Ustawienia: Urządzenia', { kind: 'page', group: GROUP.pages, to: '/settings?tab=devices' }),
      item('s2', 'Ustawienia: Tokeny API', { kind: 'page', group: GROUP.pages, to: '/settings?tab=tokens' }),
      item('s3', 'Ustawienia: Tokeny API (kopia)', { kind: 'page', group: GROUP.pages, to: '/settings/?tab=tokens#top' }),
    ];
    expect(rankPalette('ustawienia', pages, [])[0]!.items.map((i) => i.key)).toEqual(['s2', 's1']);
  });

  it('empty query: recent first (live labels, stored labels for unknown items), then unread, commands, pages', () => {
    const groups = rankPalette('', items, [
      { to: '/chat/c3', at: 3 },
      { to: '/tasks/zz', at: 2, label: 'Stare zadanie', kind: 'task' },
      { to: '/gone', at: 1 },
    ]);
    expect(groups.map((g) => g.heading)).toEqual([GROUP.recent, GROUP.unread, GROUP.commands, GROUP.pages]);
    expect(groups[0]!.items.map((i) => i.label)).toEqual(['frontend', 'Stare zadanie']);
    expect(groups[1]!.items.map((i) => i.label)).toEqual(['ogłoszenia']);
  });

  it('groupItems keeps first-appearance order', () => {
    expect(groupItems([item('a', 'A'), item('b', 'B', { group: 'X' }), item('c', 'C')]).map((g) => [g.heading, g.items.length])).toEqual([
      [GROUP.channels, 2],
      ['X', 1],
    ]);
  });
});

describe('unread navigation', () => {
  const ch = (id: string, name: string, unread = 0, extra: Partial<UnreadChannelLike> = {}): UnreadChannelLike => ({
    id,
    kind: 'public',
    name,
    unread,
    mentions: 0,
    lastMessageAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...extra,
  });
  const list = sidebarOrder(
    [
      ch('dm1', '', 2, { kind: 'dm', lastMessageAt: '2026-02-01T00:00:00Z' }),
      ch('b', 'backend', 1),
      ch('a', 'ogólny', 0, { isDefault: true }),
      ch('z', 'żółty', 4),
      ch('dm2', '', 0, { kind: 'dm', lastMessageAt: '2026-03-01T00:00:00Z' }),
      ch('p', 'inny-projekt', 5, { projectId: 'other' }),
    ],
    'mine',
  );

  it('orders like the sidebar and filters other projects', () => {
    expect(list.map((c) => c.id)).toEqual(['a', 'b', 'z', 'dm2', 'dm1']);
  });

  it('finds the next / previous unread conversation with wrap-around', () => {
    expect(adjacentUnread(list, 'a', 1)?.id).toBe('b');
    expect(adjacentUnread(list, 'b', 1)?.id).toBe('z');
    expect(adjacentUnread(list, 'z', 1)?.id).toBe('dm1');
    expect(adjacentUnread(list, 'dm1', 1)?.id).toBe('b');
    expect(adjacentUnread(list, 'b', -1)?.id).toBe('dm1');
    expect(adjacentUnread(list, null, 1)?.id).toBe('b');
    expect(adjacentUnread(list, null, -1)?.id).toBe('dm1');
    expect(adjacentUnread([ch('x', 'x')], null, 1)).toBeNull();
    expect(adjacentUnread([ch('x', 'x', 3)], 'x', 1)).toBeNull();
  });

  it('reads the channel id from the path', () => {
    expect(channelIdFromPath('/chat/0b1e2d3c-4a5b-4c6d-8e7f-001122334455')).toBe('0b1e2d3c-4a5b-4c6d-8e7f-001122334455');
    expect(channelIdFromPath('/chat')).toBeNull();
  });
});
