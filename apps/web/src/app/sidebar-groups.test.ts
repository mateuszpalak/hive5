import { describe, expect, it } from 'vitest';
import type { SidebarGroup } from '@hive/contracts';
import { normalizeSidebarGroups } from '@hive/contracts';
import { arrangeGroups, deleteGroup, moveGroup, moveItem, nudgeItem, renameGroup } from './sidebar-groups';

const groups: SidebarGroup[] = [
  { id: 'a', name: 'Projekty', items: ['1', '2'] },
  { id: 'b', name: 'Zespół', items: ['3'] },
];

describe('sidebar groups (U8)', () => {
  it('arranges items into groups in the group order, the rest in the given order', () => {
    const r = arrangeGroups(
      ['4', '3', '2', '1', '5'],
      [
        { id: 'a', name: 'A', items: ['2', 'x', '1'] },
        { id: 'b', name: 'B', items: ['1', '3'] },
      ],
      (x) => x,
    );
    expect(r.groups.map((g) => g.members)).toEqual([['2', '1'], ['3']]);
    expect(r.rest).toEqual(['4', '5']);
  });

  it('moves an item between groups, before / after a neighbour, or out of every group', () => {
    expect(moveItem(groups, '1', 'b', { before: '3' })[1]!.items).toEqual(['1', '3']);
    expect(moveItem(groups, '1', 'b', { after: '3' })[1]!.items).toEqual(['3', '1']);
    expect(moveItem(groups, '9', 'a', 'start')[0]!.items).toEqual(['9', '1', '2']);
    expect(moveItem(groups, '2', 'a', { before: '1' })[0]!.items).toEqual(['2', '1']);
    expect(moveItem(groups, '1', null).flatMap((g) => g.items)).toEqual(['2', '3']);
    // a neighbour from another group falls back to the end
    expect(moveItem(groups, '1', 'b', { before: 'zz' })[1]!.items).toEqual(['3', '1']);
  });

  it('reorders, renames and deletes groups', () => {
    expect(moveGroup(groups, 'b', 0).map((g) => g.id)).toEqual(['b', 'a']);
    expect(moveGroup(groups, 'a', 9).map((g) => g.id)).toEqual(['b', 'a']);
    expect(renameGroup(groups, 'a', '  Nowe  ')[0]!.name).toBe('Nowe');
    expect(renameGroup(groups, 'a', '   ')[0]!.name).toBe('Projekty');
    expect(deleteGroup(groups, 'a').map((g) => g.id)).toEqual(['b']);
    expect(nudgeItem(groups, '2', -1)[0]!.items).toEqual(['2', '1']);
    expect(nudgeItem(groups, '1', -1)[0]!.items).toEqual(['1', '2']);
  });

  it('normalizes: one group per item, unique group ids', () => {
    expect(normalizeSidebarGroups([...groups, { id: 'c', name: ' X ', items: ['1', '4', '4'] }, { id: 'a', name: 'dup', items: [] }])).toEqual([...groups, { id: 'c', name: 'X', items: ['4'] }]);
  });
});
