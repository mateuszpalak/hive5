import { animate } from 'motion/react';

const FLIGHT_LAYER_Z = '60';
const LEAVE_S = 0.15;
const LEAVE_SCALE = 0.96;
const IDENTITY_ATTRIBUTES = ['id', 'tabindex', 'role', 'aria-describedby', 'data-testid'];

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function ghostOf(source: HTMLElement, at: Box, identity: readonly string[] = []): HTMLElement {
  const ghost = source.cloneNode(true) as HTMLElement;
  for (const name of [...IDENTITY_ATTRIBUTES, ...identity]) ghost.removeAttribute(name);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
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
    opacity: '',
  });
  document.body.appendChild(ghost);
  return ghost;
}

export function fadeAway(source: HTMLElement, at: Box, identity: readonly string[] = []): void {
  const ghost = ghostOf(source, at, identity);
  void animate(ghost, { opacity: [1, 0], scale: [1, LEAVE_SCALE] }, { duration: LEAVE_S, ease: 'easeOut' }).then(() => ghost.remove());
}

export function isInside(box: Box, area: Box): boolean {
  return box.left + box.width >= area.left && box.left <= area.left + area.width && box.top >= area.top - 1 && box.top + box.height <= area.top + area.height + 1;
}
