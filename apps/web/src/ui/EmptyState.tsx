import type { ReactNode } from 'react';
import { cn } from './cn';
import { DEFAULT_MASCOT } from './mascots';
import './plush.css';

/** Plush art for empty states. Placeholders from the splash for now; swap a path for dedicated art later. */
export const ILLUSTRATIONS = {
  bee: DEFAULT_MASCOT,
  hive: '/splash/hive.webp',
} as const;

type Size = 'sm' | 'md' | 'lg';
const ART: Record<Size, string> = { sm: 'h-16', md: 'h-28', lg: 'h-36' };

/** A felt illustration resting on a soft honey glow, gently bobbing (still under reduced motion). */
export function PlushArt({ src, alt = '', size = 'md', still = false, className }: { src: string; alt?: string; size?: Size; still?: boolean; className?: string }) {
  return (
    <div className={cn('relative grid place-items-center', className)} aria-hidden={alt ? undefined : true}>
      <div className="pointer-events-none absolute inset-[-18%] rounded-full bg-[radial-gradient(closest-side,rgb(251_191_36/0.24),rgb(251_191_36/0.08)_55%,transparent)] dark:bg-[radial-gradient(closest-side,rgb(251_191_36/0.16),rgb(251_191_36/0.05)_55%,transparent)]" />
      <img src={src} alt={alt} draggable={false} className={cn('relative w-auto object-contain drop-shadow-[0_6px_10px_rgb(120_53_15/0.18)] select-none', ART[size], !still && 'plush-bob')} />
      <div className={cn('relative -mt-1 h-2 w-1/2 rounded-[50%] bg-amber-950/15 blur-[3px] dark:bg-black/40', !still && 'plush-shadow')} />
    </div>
  );
}

/** The hive with a bee buzzing around it: the "nothing here yet" scene of a board. */
export function HiveScene({ size = 'md', className }: { size?: Size; className?: string }) {
  return (
    <div className={cn('relative', className)} aria-hidden>
      <PlushArt src={ILLUSTRATIONS.hive} size={size} still />
      <img src={ILLUSTRATIONS.bee} alt="" draggable={false} className="plush-bob absolute -top-[6%] -left-[36%] h-[46%] w-auto drop-shadow-[0_4px_6px_rgb(120_53_15/0.2)] select-none" />
    </div>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  /** image path (see ILLUSTRATIONS) or any node, e.g. <HiveScene />; shown instead of the icon */
  illustration?: string | ReactNode;
  illustrationAlt?: string;
  size?: Size;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, illustration, illustrationAlt, size = 'md', title, description, action, className }: EmptyStateProps) {
  const art = typeof illustration === 'string' ? <PlushArt src={illustration} alt={illustrationAlt ?? ''} size={size} /> : illustration;
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 px-6 py-12 text-center', illustration != null && size !== 'sm' && 'gap-4', size === 'sm' && 'gap-2 py-6', className)}>
      {art ? <div className="mb-1">{art}</div> : icon && <div className="grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted [&>svg]:size-6">{icon}</div>}
      <div className="space-y-1">
        <h3 className={cn('font-display font-bold text-balance', size === 'sm' ? 'text-sm' : 'text-base')}>{title}</h3>
        {description && <p className={cn('mx-auto max-w-sm text-pretty text-muted', size === 'sm' ? 'text-xs' : 'text-sm')}>{description}</p>}
      </div>
      {action}
    </div>
  );
}
