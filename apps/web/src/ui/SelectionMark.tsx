import { motion } from 'motion/react';
import { cn } from './cn';
import { spring } from './springs';

export function SelectionMark({ group, className }: { group: string; className?: string }) {
  return (
    <motion.span
      aria-hidden
      data-selection-mark=""
      layoutId={group}
      transition={spring.noBounce}
      className={cn('pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-selected', className)}
    />
  );
}
