import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { sectionEnter, spring } from '@/ui';

export const CARD_ATTRIBUTE = 'data-task-card';
const SETTLE_AFTER_DROP_MS = 600;
const MIN_SHIFT_PX = 1;
const ENTER_RISE_PX = 8;
const FLIGHT_LAYER_Z = '60';

interface Spot {
  x: number;
  y: number;
}

interface Seen {
  spot: Spot;
  view: DOMRect;
}

interface Flight {
  ghost: HTMLElement;
  card: HTMLElement;
  stop: () => void;
}

function measure(root: HTMLElement): Map<string, { el: HTMLElement; seen: Seen }> {
  const out = new Map<string, { el: HTMLElement; seen: Seen }>();
  for (const el of root.querySelectorAll<HTMLElement>(`[${CARD_ATTRIBUTE}]`)) {
    const view = el.getBoundingClientRect();
    const spot = { x: view.left + root.scrollLeft, y: view.top + (el.parentElement?.scrollTop ?? 0) };
    out.set(el.getAttribute(CARD_ATTRIBUTE)!, { el, seen: { spot, view } });
  }
  return out;
}

function ghostOf(card: HTMLElement, at: DOMRect): HTMLElement {
  const ghost = card.cloneNode(true) as HTMLElement;
  for (const name of [CARD_ATTRIBUTE, 'id', 'tabindex', 'role', 'aria-describedby']) ghost.removeAttribute(name);
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${at.left}px`,
    top: `${at.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    margin: '0',
    zIndex: FLIGHT_LAYER_Z,
    pointerEvents: 'none',
    transform: '',
    transition: 'none',
  });
  document.body.appendChild(ghost);
  return ghost;
}

function land(flight: Flight): void {
  flight.stop();
  flight.ghost.remove();
  flight.card.style.opacity = '';
}

export function useCardMotion(container: RefObject<HTMLElement | null>, layout: unknown, dragging: boolean): void {
  const reduced = useReducedMotion();
  const previous = useRef<Map<string, Seen> | null>(null);
  const flights = useRef(new Map<string, Flight>());
  const droppedAt = useRef(0);
  const wasDragging = useRef(dragging);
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
    previous.current = new Map([...now].map(([id, { seen }]) => [id, seen]));
    if (!before || reduced || dragging || Date.now() - droppedAt.current < SETTLE_AFTER_DROP_MS) {
      for (const flight of flights.current.values()) land(flight);
      flights.current.clear();
      return;
    }
    for (const [id, { el, seen }] of now) {
      const old = before.get(id);
      if (!old) {
        if (before.size > 0) void animate(el, { opacity: [0, 1], y: [ENTER_RISE_PX, 0] }, sectionEnter);
        continue;
      }
      if (Math.abs(old.spot.x - seen.spot.x) < MIN_SHIFT_PX && Math.abs(old.spot.y - seen.spot.y) < MIN_SHIFT_PX) continue;
      const running = flights.current.get(id);
      const from = running ? running.ghost.getBoundingClientRect() : old.view;
      if (running) land(running);
      const ghost = ghostOf(el, seen.view);
      el.style.opacity = '0';
      const controls = animate(ghost, { x: [from.left - seen.view.left, 0], y: [from.top - seen.view.top, 0] }, spring.soft);
      const flight: Flight = { ghost, card: el, stop: () => controls.stop() };
      flights.current.set(id, flight);
      void controls.then(() => {
        if (flights.current.get(id) !== flight) return;
        flights.current.delete(id);
        land(flight);
      });
    }
  }, [container, layout, dragging, reduced]);
}
