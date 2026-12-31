import { useLayoutEffect, useRef, type RefObject } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { fadeAway, isInside, type Box } from './ghost';
import { sectionEnter, spring } from './springs';

const MOST_ROWS = 60;
const MOST_LEAVING = 6;
const ENTER_RISE_PX = 8;

interface Spot {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Spots = Map<HTMLElement, Spot>;

const rowsOf = (list: HTMLElement): HTMLElement[] => [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement);

function measure(rows: HTMLElement[]): Spots {
  return new Map(rows.map((el) => [el, { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }]));
}

function sameRows(rows: HTMLElement[], before: Spots): boolean {
  if (rows.length !== before.size) return false;
  let i = 0;
  for (const el of before.keys()) if (rows[i++] !== el) return false;
  return true;
}

function shiftNow(el: HTMLElement): Pick<Spot, 'x' | 'y'> {
  const { transform } = getComputedStyle(el);
  if (!transform || transform === 'none') return { x: 0, y: 0 };
  const { m41, m42 } = new DOMMatrixReadOnly(transform);
  return { x: m41, y: m42 };
}

function clipOf(list: HTMLElement): Box {
  let box = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  for (let el: HTMLElement | null = list.parentElement; el; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === 'visible') continue;
    const r = el.getBoundingClientRect();
    box = { left: Math.max(box.left, r.left), top: Math.max(box.top, r.top), right: Math.min(box.right, r.right), bottom: Math.min(box.bottom, r.bottom) };
  }
  return { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top };
}

function leaveFrom(list: HTMLElement, gone: [HTMLElement, Spot][]): void {
  const origin = list.getBoundingClientRect();
  const base = { x: list.offsetLeft, y: list.offsetTop };
  const clip = clipOf(list);
  const positioned = getComputedStyle(list).position !== 'static';
  for (const [el, spot] of gone.slice(0, MOST_LEAVING)) {
    const left = origin.left + spot.x - (positioned ? 0 : base.x);
    const top = origin.top + spot.y - (positioned ? 0 : base.y);
    const box = { left, top, width: spot.width, height: spot.height };
    if (spot.width > 0 && isInside(box, clip)) fadeAway(el, box);
  }
}

export function useListMotion(list: RefObject<HTMLElement | null>): void {
  const reduced = useReducedMotion();
  const previous = useRef<Spots | null>(null);

  useLayoutEffect(() => {
    const root = list.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const refresh = new ResizeObserver(() => {
      const rows = rowsOf(root);
      if (rows.length <= MOST_ROWS) previous.current = measure(rows);
    });
    refresh.observe(root);
    return () => refresh.disconnect();
  }, [list]);

  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const rows = rowsOf(root);
    const before = previous.current;
    if (before && sameRows(rows, before)) return;
    if (rows.length > MOST_ROWS) {
      previous.current = null;
      return;
    }
    const now = measure(rows);
    previous.current = now;
    if (!before || reduced || !rows.some((el) => before.has(el))) return;
    for (const [el, spot] of now) {
      const old = before.get(el);
      if (!old) {
        void animate(el, { opacity: [0, 1], y: [ENTER_RISE_PX, 0] }, sectionEnter);
        continue;
      }
      const shift = shiftNow(el);
      const from = { x: old.x - spot.x + shift.x, y: old.y - spot.y + shift.y };
      if (Math.abs(from.x) < 1 && Math.abs(from.y) < 1) continue;
      void animate(el, { x: [from.x, 0], y: [from.y, 0] }, spring.noBounce);
    }
    leaveFrom(
      root,
      [...before].filter(([el]) => !now.has(el)),
    );
  });
}
