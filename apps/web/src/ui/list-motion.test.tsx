import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const h = vi.hoisted(() => ({ animate: vi.fn(() => Promise.resolve()), reduced: false }));
vi.mock('motion/react', async (original) => ({ ...(await original<typeof import('motion/react')>()), animate: h.animate, useReducedMotion: () => h.reduced }));

import { ListGroup, ListRow } from './List';

const ROW_PX = 64;
const list = (ids: string[]) => (
  <ListGroup>
    {ids.map((id) => (
      <ListRow key={id} title={id} />
    ))}
  </ListGroup>
);
const movedTitles = () => h.animate.mock.calls.map((call) => (call as unknown as [HTMLElement])[0].textContent);

beforeEach(() => {
  h.animate.mockClear();
  h.reduced = false;
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return this.parentElement ? [...this.parentElement.children].indexOf(this) * ROW_PX : 0;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('rows of a list (PLQ-991)', () => {
  it('do not move when the list opens', () => {
    render(list(['a', 'b']));
    expect(h.animate).not.toHaveBeenCalled();
  });

  it('a new row rises in and the others move to make room', () => {
    const view = render(list(['a', 'b']));
    view.rerender(list(['new', 'a', 'b']));
    expect(movedTitles()).toEqual(['new', 'a', 'b']);
    expect(h.animate).toHaveBeenCalledWith(expect.anything(), { x: [0, 0], y: [-ROW_PX, 0] }, expect.anything());
  });

  it('stay still when another list takes the place, and under reduced motion', () => {
    const view = render(list(['a', 'b']));
    view.rerender(list(['c', 'd']));
    expect(h.animate).not.toHaveBeenCalled();
    h.reduced = true;
    view.rerender(list(['d', 'c']));
    view.rerender(list(['c']));
    expect(h.animate).not.toHaveBeenCalled();
  });
});
