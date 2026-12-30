import { afterEach, describe, expect, it } from 'vitest';
import { needsKeyAction, neighbour, shownItem } from './selection';

function press(key: string, target: Element = document.body, mods: Partial<KeyboardEvent> = {}) {
  return { key, target, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0, ...mods };
}

function add(html: string): Element {
  document.body.innerHTML = html;
  return document.body.querySelector('[data-focus]')!;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('keys of the Needs you screen', () => {
  it('moves and opens with letters, arrows and Enter', () => {
    expect(['j', 'ArrowDown', 'k', 'ArrowUp', 'o', 'Enter', 'Escape', 'x'].map((k) => needsKeyAction(press(k), 'a'))).toEqual(['next', 'next', 'previous', 'previous', 'open', 'open', 'back', null]);
  });

  it('leaves typing and other shortcuts alone', () => {
    const input = add('<textarea data-focus></textarea>');
    for (const key of ['j', 'k', 'o', 'Enter', 'ArrowDown']) expect(needsKeyAction(press(key, input), 'a')).toBeNull();
    for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) expect(needsKeyAction(press('j', document.body, { [mod]: true }), 'a')).toBeNull();
  });

  it('leaves Enter and arrows to a focused button, and opens only from the row that is selected', () => {
    const button = add('<button data-focus>Approve</button>');
    expect(needsKeyAction(press('Enter', button), 'a')).toBeNull();
    expect(needsKeyAction(press('ArrowDown', button), 'a')).toBeNull();
    const row = add('<button data-focus data-needs-row="b">Row</button>');
    expect(needsKeyAction(press('Enter', row), 'a')).toBeNull();
    expect(needsKeyAction(press('Enter', row), 'b')).toBe('open');
    expect(needsKeyAction(press('ArrowDown', row), 'a')).toBe('next');
  });
});

describe('the selected item', () => {
  it('stops at both ends and starts at the first', () => {
    expect(neighbour(['a', 'b'], 'a', 1)).toBe('b');
    expect(neighbour(['a', 'b'], 'b', 1)).toBeNull();
    expect(neighbour(['a', 'b'], 'a', -1)).toBeNull();
    expect(neighbour(['a', 'b'], null, 1)).toBe('a');
  });

  it('is the asked one, then the next after one that is gone, then the first only side by side', () => {
    const shown = (asked: string | null, keys: string[], keysBefore: string[], sideBySide = true) => shownItem({ asked, keys, keysBefore, sideBySide });
    expect(shown('b', ['a', 'b', 'c'], [])).toBe('b');
    expect(shown('b', ['a', 'c'], ['a', 'b', 'c'], false)).toBe('c');
    expect(shown('c', ['a', 'b'], ['a', 'b', 'c'])).toBe('a');
    expect(shown(null, ['a'], ['a'])).toBe('a');
    expect(shown(null, ['a'], ['a'], false)).toBeNull();
    expect(shown('gone', ['a'], ['a'], false)).toBeNull();
    expect(shown('b', [], ['b'])).toBeNull();
  });
});
