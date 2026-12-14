import { useEffect, useState } from 'react';
import { cn } from './cn';
import { uiMessages } from './messages';

export const SKELETON_DELAY_MS = 300;

export function useShownAfter(delayMs: number = SKELETON_DELAY_MS): boolean {
  const [shown, setShown] = useState(delayMs <= 0);
  useEffect(() => {
    if (delayMs <= 0) return;
    const id = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(id);
  }, [delayMs]);
  return shown;
}

export function Skeleton({ className, quiet }: { className?: string; quiet?: boolean }) {
  return <span aria-hidden data-skeleton className={cn('block rounded-xs', quiet ? 'bg-selected' : 'bg-raised', className)} />;
}

const ROW_WIDTHS = [
  ['w-[70%]', 'w-[40%]'],
  ['w-[55%]', 'w-[30%]'],
  ['w-[80%]', 'w-[45%]'],
  ['w-[60%]', 'w-[35%]'],
  ['w-[72%]', 'w-[28%]'],
] as const;

export interface SkeletonListProps {
  rows?: number;
  heading?: boolean;
  delayMs?: number;
  label?: string;
  className?: string;
}

export function SkeletonList({ rows = 5, heading = true, delayMs = SKELETON_DELAY_MS, label, className }: SkeletonListProps) {
  const shown = useShownAfter(delayMs);
  return (
    <div role="status" aria-label={label ?? uiMessages.t('loading')} aria-busy className={cn('flex flex-col gap-3.5', className)} data-testid="skeleton-list">
      {shown && (
        <>
          {heading && <Skeleton className="h-3.5 w-2/5 rounded-xs" />}
          {Array.from({ length: rows }, (_, i) => {
            const [a, b] = ROW_WIDTHS[i % ROW_WIDTHS.length]!;
            return (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="size-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className={cn('h-2.5', a)} />
                  <Skeleton quiet className={cn('h-2', b)} />
                </div>
                <Skeleton quiet className="h-5 w-14 shrink-0 rounded-sm" />
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
