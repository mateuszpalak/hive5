import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const h = vi.hoisted(() => ({ reduced: false, finish: [] as (() => void)[] }));
vi.mock('motion/react', async (original) => ({
  ...(await original<typeof import('motion/react')>()),
  useReducedMotion: () => h.reduced,
  animate: () => Object.assign(new Promise<void>((done) => h.finish.push(done)), { stop: () => {} }),
}));

import { CARD_ATTRIBUTE, useCardMotion } from './card-motion';

function Lanes({ lanes, dragging = false }: { lanes: string[][]; dragging?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useCardMotion(root, lanes, dragging);
  return (
    <div ref={root}>
      {lanes.map((ids, lane) => (
        <div key={lane}>
          {ids.map((id) => (
            <p key={id} {...{ [CARD_ATTRIBUTE]: id }}>
              {id}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}
const ghosts = () => [...document.querySelectorAll('body > [aria-hidden]')].map((g) => g.textContent);

beforeEach(() => {
  h.reduced = false;
  h.finish = [];
});
afterEach(cleanup);

describe('cards of the board (PLQ-991)', () => {
  it('a card taken off the board fades out and leaves nothing behind', async () => {
    const view = render(<Lanes lanes={[['a', 'b'], []]} />);
    view.rerender(<Lanes lanes={[['a'], []]} />);
    expect(ghosts()).toEqual(['b']);
    h.finish.forEach((done) => done());
    await vi.waitFor(() => expect(ghosts()).toEqual([]));
  });

  it('a card moved to another lane flies there, then the real card shows again', async () => {
    const view = render(<Lanes lanes={[['a'], []]} />);
    view.rerender(<Lanes lanes={[[], ['a']]} />);
    expect(ghosts()).toEqual(['a']);
    const card = view.container.querySelector<HTMLElement>(`[${CARD_ATTRIBUTE}="a"]`)!;
    expect(card.style.opacity).toBe('0');
    h.finish.forEach((done) => done());
    await vi.waitFor(() => expect(ghosts()).toEqual([]));
    expect(card.style.opacity).toBe('');
  });

  it('nothing flies under reduced motion or while a person drags', () => {
    h.reduced = true;
    const view = render(<Lanes lanes={[['a', 'b'], []]} />);
    view.rerender(<Lanes lanes={[['a'], []]} />);
    h.reduced = false;
    view.rerender(<Lanes lanes={[[], ['a']]} dragging />);
    expect(ghosts()).toEqual([]);
  });
});
