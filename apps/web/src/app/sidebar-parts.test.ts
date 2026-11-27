import { describe, expect, it } from 'vitest';
import { collapseList } from './sidebar-parts';

describe('collapseList', () => {
  const ten = Array.from({ length: 10 }, (_, i) => i);

  it('shows short lists whole (never „+1 więcej”)', () => {
    expect(collapseList([1, 2, 3], 5)).toEqual({ shown: [1, 2, 3], hidden: 0 });
    expect(collapseList([1, 2, 3, 4, 5, 6], 5)).toEqual({ shown: [1, 2, 3, 4, 5, 6], hidden: 0 });
  });

  it('cuts long lists but keeps the items that must stay visible, in order', () => {
    expect(collapseList(ten, 4)).toEqual({ shown: [0, 1, 2, 3], hidden: 6 });
    expect(collapseList(ten, 4, (n) => n === 8)).toEqual({ shown: [0, 1, 2, 3, 8], hidden: 5 });
  });
});
