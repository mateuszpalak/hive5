import type { CSSProperties } from 'react';
import { cn, PlushMascot } from '@/ui';

export function AppIcon({ className }: { className?: string }) {
  return <img src="/favicon.svg" alt="" aria-hidden draggable={false} className={cn('size-7 shrink-0 rounded-[22%] ring-1 ring-line', className)} />;
}

export function AppMark({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <AppIcon />
      <span className="text-base font-semibold text-ink">Hive5</span>
    </span>
  );
}

export function FlyingBee({ image = '/mascots/hive5-guide.webp', className, style }: { image?: string; className?: string; style?: CSSProperties }) {
  return (
    <span aria-hidden data-mood="flying" className={cn('relative block', className)} style={style}>
      <PlushMascot image={image} live className="inset-0" />
    </span>
  );
}
