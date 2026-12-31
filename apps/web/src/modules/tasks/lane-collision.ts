import { closestCenter, closestCorners, pointerWithin, type CollisionDetection } from '@dnd-kit/core';

export const LANE_PREFIX = 'col:';

export function laneUnderPointer(cardsOf: (lane: string) => readonly string[]): CollisionDetection {
  return (args) => {
    const lanes = args.droppableContainers.filter(({ id }) => String(id).startsWith(LANE_PREFIX));
    const lane = pointerWithin({ ...args, droppableContainers: lanes })[0] ?? closestCenter({ ...args, droppableContainers: lanes })[0];
    if (!lane) return [];
    const cards = new Set(cardsOf(String(lane.id).slice(LANE_PREFIX.length)));
    const nearest = closestCorners({ ...args, droppableContainers: args.droppableContainers.filter(({ id }) => cards.has(String(id))) });
    return nearest.length > 0 ? nearest : [lane];
  };
}
