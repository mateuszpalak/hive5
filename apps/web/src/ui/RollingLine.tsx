import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from './cn';
import { fadeEase, spring } from './springs';

const TRAVEL = '0.9em';
const FADE_S = 0.15;
const SHOWN_AT_LEAST_MS = 600;

function useUnhurried(id: string, content: ReactNode): { id: string; content: ReactNode } {
  const [shown, setShown] = useState({ id, content });
  const since = useRef(0);
  const latest = useRef({ id, content });
  useEffect(() => {
    latest.current = { id, content };
  });
  useEffect(() => {
    if (id === shown.id) return;
    const show = () => {
      since.current = Date.now();
      setShown(latest.current);
    };
    const timer = setTimeout(show, Math.max(0, since.current + SHOWN_AT_LEAST_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [id, shown.id]);
  return id === shown.id ? { id, content } : shown;
}

export function RollingLine({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const line = useUnhurried(id, children);
  return (
    <span className={cn('relative inline-grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-hidden align-bottom', className)}>
      <AnimatePresence initial={false}>
        <motion.span
          key={line.id}
          className="min-w-0 truncate [grid-area:1/1]"
          initial={{ y: TRAVEL, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: `-${TRAVEL}`, opacity: 0 }}
          transition={{ y: spring.noBounce, opacity: { duration: FADE_S, ease: fadeEase } }}
        >
          {line.content}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
