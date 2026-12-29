import type { Transition } from 'motion/react';

export const spring = {
  follow: { type: 'spring', stiffness: 900, damping: 50, mass: 1 },
  settle: { type: 'spring', stiffness: 280, damping: 22, mass: 1 },
  soft: { type: 'spring', stiffness: 260, damping: 24, mass: 1 },
  noBounce: { type: 'spring', stiffness: 400, damping: 40, mass: 1 },
} as const satisfies Record<string, Transition>;

export const fadeEase = [0.22, 1, 0.36, 1] as const;

export const sectionEnter: Transition = { y: spring.noBounce, opacity: { duration: 0.3, ease: fadeEase } };
