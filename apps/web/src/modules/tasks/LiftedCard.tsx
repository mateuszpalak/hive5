import { useState, type ReactNode } from 'react';
import { useDndMonitor } from '@dnd-kit/core';
import { motion, useMotionValue, useReducedMotion, useSpring, useTransform, useVelocity } from 'motion/react';
import { spring } from '@/ui';

const LIFT_SCALE = 1.03;
const FULL_LEAN_SPEED = 1400;
const MOST_LEAN_DEG = 5;

export function LiftedCard({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const [held, setHeld] = useState(true);
  const x = useMotionValue(0);
  useDndMonitor({
    onDragMove: ({ delta }) => x.set(delta.x),
    onDragEnd: () => setHeld(false),
    onDragCancel: () => setHeld(false),
  });
  const speed = useVelocity(x);
  const lean = useSpring(useTransform(speed, [-FULL_LEAN_SPEED, FULL_LEAN_SPEED], [-MOST_LEAN_DEG, MOST_LEAN_DEG]), { stiffness: 260, damping: 24 });
  return (
    <motion.div initial={{ scale: 1 }} animate={{ scale: held && !reduced ? LIFT_SCALE : 1 }} transition={spring.settle} style={reduced ? undefined : { rotate: lean }} data-testid="lifted-card">
      {children}
    </motion.div>
  );
}
