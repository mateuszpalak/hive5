import { describe, expect, it } from 'vitest';
import type { ClientRect, CollisionDetection, DroppableContainer } from '@dnd-kit/core';
import { laneUnderPointer } from './lane-collision';

const rect = (left: number, top: number, width: number, height: number): ClientRect => ({ left, top, width, height, right: left + width, bottom: top + height });
const rects = new Map([
  ['col:todo', rect(0, 0, 200, 600)],
  ['col:done', rect(210, 0, 200, 600)],
  ['a', rect(0, 0, 200, 60)],
  ['b', rect(0, 70, 200, 60)],
]);
const hit = (pointer: { x: number; y: number }, cards: Record<string, string[]>) =>
  laneUnderPointer((lane) => cards[lane] ?? [])({
    active: {} as Parameters<CollisionDetection>[0]['active'],
    collisionRect: rect(pointer.x - 150, pointer.y - 20, 200, 60),
    droppableRects: rects,
    droppableContainers: [...rects.keys()].map((id) => ({ id }) as DroppableContainer),
    pointerCoordinates: pointer,
  })[0]?.id;

describe('the lane a dragged card is over (PLQ-991)', () => {
  it('is the one under the pointer, even when a card of the other lane is closer', () => {
    expect(hit({ x: 230, y: 30 }, { todo: ['a', 'b'] })).toBe('col:done');
  });

  it('is the same wherever the cards have moved to, so the lanes cannot alternate', () => {
    expect(hit({ x: 230, y: 30 }, { todo: ['a'], done: ['b'] })).toBe('b');
    expect(hit({ x: 230, y: 30 }, { todo: ['a', 'b'] })).toBe('col:done');
  });

  it('is the closest one when the pointer is outside of the board', () => {
    expect(hit({ x: 300, y: -80 }, {})).toBe('col:done');
  });
});
