import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { fadeAway, ghostOf, isInside, sectionEnter, spring, type Box } from '@/ui';

export const CARD_ATTRIBUTE = 'data-task-card';
const SETTLE_AFTER_DROP_MS = 600;
const MIN_SHIFT_PX = 1;
const ENTER_RISE_PX = 8;
const LANE_DELAY_S = 0.04;
const CARD_DELAYS_S = [0, 0.05, 0.09, 0.12, 0.14];
const MOST_LANES_DELAYED = 4;
const MOST_LEAVING = 12;
const LIFT_SCALE = 1.04;
const LIFT_TILT_DEG = 2;
const RECEIVED_SCALE = 1.9;

interface Seen {
  el: HTMLElement;
  lane: HTMLElement | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Flight {
  ghost: HTMLElement;
  card: HTMLElement;
  stop: () => void;
}

function measure(root: HTMLElement): Map<string, Seen> {
  const out = new Map<string, Seen>();
  for (const el of root.querySelectorAll<HTMLElement>(`[${CARD_ATTRIBUTE}]`)) {
    const lane = el.parentElement;
    const view = el.getBoundingClientRect();
    out.set(el.getAttribute(CARD_ATTRIBUTE)!, { el, lane, x: view.left + root.scrollLeft, y: view.top + (lane?.scrollTop ?? 0), width: view.width, height: view.height });
  }
  return out;
}

const viewOf = (root: HTMLElement, seen: Seen): Box => ({
  left: seen.x - root.scrollLeft,
  top: seen.y - (seen.lane?.scrollTop ?? 0),
  width: seen.width,
  height: seen.height,
});

function land(flight: Flight): void {
  flight.stop();
  flight.ghost.remove();
  flight.card.style.opacity = '';
}

function arriveInWave(cards: Iterable<Seen>): void {
  const lanes = new Map<HTMLElement | null, number>();
  for (const { el, lane } of cards) {
    const place = lanes.get(lane) ?? 0;
    lanes.set(lane, place + 1);
    const laneIndex = Math.min([...lanes.keys()].indexOf(lane), MOST_LANES_DELAYED);
    const delay = laneIndex * LANE_DELAY_S + CARD_DELAYS_S[Math.min(place, CARD_DELAYS_S.length - 1)]!;
    void animate(el, { opacity: [0, 1], y: [ENTER_RISE_PX, 0] }, { ...sectionEnter, delay });
  }
}

function leave(root: HTMLElement, gone: Seen[]): void {
  for (const seen of gone.slice(0, MOST_LEAVING)) {
    const box = viewOf(root, seen);
    if (seen.lane?.isConnected && isInside(box, seen.lane.getBoundingClientRect())) fadeAway(seen.el, box, [CARD_ATTRIBUTE]);
  }
}

function fly(card: HTMLElement, from: Box, to: Box, changesLane: boolean): Flight & { done: PromiseLike<unknown> } {
  const ghost = ghostOf(card, to, [CARD_ATTRIBUTE]);
  card.style.opacity = '0';
  const x = [from.left - to.left, 0];
  const moves = [animate(ghost, { x, y: [from.top - to.top, 0] }, spring.soft)];
  if (changesLane) {
    ghost.style.boxShadow = 'var(--shadow-float)';
    moves.push(animate(ghost, { scale: [1, LIFT_SCALE, 1], rotate: [0, x[0]! < 0 ? LIFT_TILT_DEG : -LIFT_TILT_DEG, 0] }, { duration: 0.4, ease: 'easeInOut' }));
  }
  return { ghost, card, stop: () => moves.forEach((m) => m.stop()), done: Promise.all(moves) };
}

export function useCardMotion(container: RefObject<HTMLElement | null>, layout: unknown, dragging: boolean, compact = false): void {
  const reduced = useReducedMotion();
  const previous = useRef<Map<string, Seen> | null>(null);
  const flights = useRef(new Map<string, Flight>());
  const droppedAt = useRef(0);
  const wasDragging = useRef(dragging);
  const wasCompact = useRef(compact);
  if (wasDragging.current && !dragging) droppedAt.current = Date.now();
  wasDragging.current = dragging;

  useEffect(() => {
    const active = flights.current;
    return () => {
      for (const flight of active.values()) land(flight);
      active.clear();
    };
  }, []);

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const now = measure(root);
    const before = previous.current;
    const resized = wasCompact.current !== compact;
    wasCompact.current = compact;
    previous.current = now;
    if (reduced || dragging || resized || Date.now() - droppedAt.current < SETTLE_AFTER_DROP_MS) {
      for (const flight of flights.current.values()) land(flight);
      flights.current.clear();
      return;
    }
    if (!before?.size) {
      arriveInWave(now.values());
      return;
    }
    for (const [id, seen] of now) {
      const old = before.get(id);
      if (!old) {
        void animate(seen.el, { opacity: [0, 1], y: [ENTER_RISE_PX, 0] }, sectionEnter);
        continue;
      }
      const changesLane = old.lane !== seen.lane;
      if (!changesLane && Math.abs(old.x - seen.x) < MIN_SHIFT_PX && Math.abs(old.y - seen.y) < MIN_SHIFT_PX) continue;
      const running = flights.current.get(id);
      const from = running ? running.ghost.getBoundingClientRect() : viewOf(root, old);
      if (running) land(running);
      const flight = fly(seen.el, from, viewOf(root, seen), changesLane);
      flights.current.set(id, flight);
      void flight.done.then(() => {
        if (flights.current.get(id) !== flight) return;
        flights.current.delete(id);
        land(flight);
      });
    }
    leave(
      root,
      [...before].filter(([id]) => !now.has(id)).map(([, seen]) => seen),
    );
  }, [container, layout, dragging, reduced, compact]);
}

export function useReceivedPulse(mark: RefObject<HTMLElement | null>, count: number): void {
  const reduced = useReducedMotion();
  const previous = useRef(count);
  useEffect(() => {
    const grew = count > previous.current;
    previous.current = count;
    if (grew && !reduced && mark.current) void animate(mark.current, { scale: [1, RECEIVED_SCALE, 1] }, { duration: 0.45, ease: 'easeOut' });
  }, [mark, count, reduced]);
}
