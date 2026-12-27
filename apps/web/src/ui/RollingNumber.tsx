import { useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { fadeEase, spring } from './springs';

const TRAVEL = '0.7em';
const FADE_S = 0.15;

type Direction = 1 | -1;

export function RollingNumber({ value, label }: { value: number; label?: string }) {
  const last = useRef({ value, direction: 1 as Direction });
  if (value !== last.current.value) last.current = { value, direction: value > last.current.value ? 1 : -1 };
  const { direction } = last.current;
  const text = label ?? String(value);
  return (
    <span className="relative inline-grid overflow-hidden align-bottom tabular-nums">
      <AnimatePresence initial={false} custom={direction} mode="popLayout">
        <motion.span
          key={text}
          custom={direction}
          className="[grid-area:1/1]"
          variants={{
            enter: (d: Direction) => ({ y: d === 1 ? TRAVEL : `-${TRAVEL}`, opacity: 0 }),
            center: { y: 0, opacity: 1 },
            exit: (d: Direction) => ({ y: d === 1 ? `-${TRAVEL}` : TRAVEL, opacity: 0 }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ y: spring.noBounce, opacity: { duration: FADE_S, ease: fadeEase } }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
