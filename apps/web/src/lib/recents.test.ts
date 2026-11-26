import { describe, expect, it } from 'vitest';
import { loadRecents, MAX_RECENTS, normalizePath, pushRecent, recencyBoost, recentKindOf, recordRecent, touchRecent } from './recents';

function memoryStore() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

const UUID = '0b1e2d3c-4a5b-4c6d-8e7f-001122334455';

describe('recents', () => {
  it('puts the newest on top, merges and caps the list', () => {
    let list = pushRecent([], { to: '/a', at: 1, label: 'A' });
    list = pushRecent(list, { to: '/b', at: 2 });
    list = pushRecent(list, { to: '/a', at: 3 });
    expect(list.map((e) => e.to)).toEqual(['/a', '/b']);
    expect(list[0]).toMatchObject({ label: 'A', at: 3 });
    for (let i = 0; i < MAX_RECENTS + 5; i++) list = pushRecent(list, { to: `/x${i}`, at: 10 + i });
    expect(list).toHaveLength(MAX_RECENTS);
  });

  it('stores per organization and survives garbage', () => {
    const store = memoryStore();
    recordRecent('org1', { to: `/chat/${UUID}?message=1`, label: 'ogólny', kind: 'channel', at: 5 }, store);
    expect(loadRecents('org1', store)).toEqual([{ to: `/chat/${UUID}`, label: 'ogólny', kind: 'channel', at: 5 }]);
    expect(loadRecents('org2', store)).toEqual([]);
    store.setItem('hive.palette.recent.org3', '{not json');
    expect(loadRecents('org3', store)).toEqual([]);
  });

  it('touch records entity pages only and keeps the more specific kind', () => {
    const store = memoryStore();
    touchRecent('o', '/settings', store, 1);
    expect(loadRecents('o', store)).toEqual([]);
    recordRecent('o', { to: `/chat/${UUID}`, label: 'Ala', kind: 'dm', at: 1 }, store);
    touchRecent('o', `/chat/${UUID}/`, store, 9);
    expect(loadRecents('o', store)).toEqual([{ to: `/chat/${UUID}`, label: 'Ala', kind: 'dm', at: 9 }]);
    touchRecent('o', `/knowledge/doc/${UUID}`, store, 10);
    expect(loadRecents('o', store)[0]).toMatchObject({ kind: 'doc' });
  });

  it('helpers', () => {
    expect(normalizePath('/tasks/1?x=1#y')).toBe('/tasks/1');
    expect(normalizePath('/')).toBe('/');
    expect(recentKindOf(`/tasks/${UUID}`)).toBe('task');
    expect(recentKindOf('/tasks')).toBeNull();
    expect(recencyBoost(-1)).toBe(0);
    expect(recencyBoost(0)).toBeGreaterThan(recencyBoost(1));
  });
});
