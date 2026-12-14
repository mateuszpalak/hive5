import type { ReactNode } from 'react';
import { cn } from './cn';
import { DEFAULT_MASCOT } from './mascots';
import './plush.css';

export const ILLUSTRATIONS = {
  bee: DEFAULT_MASCOT,
  hive: '/splash/hive.webp',
} as const;

type Size = 'sm' | 'md' | 'lg';
const ART: Record<Size, string> = { sm: 'h-16', md: 'h-28', lg: 'h-36' };

export function PlushArt({ src, alt = '', size = 'md', still = false, className }: { src: string; alt?: string; size?: Size; still?: boolean; className?: string }) {
  return (
    <div className={cn('relative grid place-items-center', className)} aria-hidden={alt ? undefined : true}>
      <div className="pointer-events-none absolute inset-[-18%] rounded-full bg-[radial-gradient(closest-side,rgb(251_191_36/0.24),rgb(251_191_36/0.08)_55%,transparent)] dark:bg-[radial-gradient(closest-side,rgb(251_191_36/0.16),rgb(251_191_36/0.05)_55%,transparent)]" />
      <img src={src} alt={alt} draggable={false} className={cn('relative w-auto object-contain drop-shadow-[0_6px_10px_rgb(120_53_15/0.18)] select-none', ART[size], !still && 'plush-bob')} />
      <div className={cn('relative -mt-1 h-2 w-1/2 rounded-[50%] bg-amber-950/15 blur-[3px] dark:bg-black/40', !still && 'plush-shadow')} />
    </div>
  );
}

export function HiveScene({ size = 'md', className }: { size?: Size; className?: string }) {
  return (
    <div className={cn('relative', className)} aria-hidden>
      <PlushArt src={ILLUSTRATIONS.hive} size={size} still />
      <img src={ILLUSTRATIONS.bee} alt="" draggable={false} className="plush-bob absolute -top-[6%] -left-[36%] h-[46%] w-auto drop-shadow-[0_4px_6px_rgb(120_53_15/0.2)] select-none" />
    </div>
  );
}

export type EmptyStateTone = 'default' | 'danger';

export interface EmptyStateProps {
  icon?: ReactNode;
  illustration?: string | ReactNode;
  illustrationAlt?: string;
  size?: Size;
  tone?: EmptyStateTone;
  title: ReactNode;
  description?: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  hint?: ReactNode;
  className?: string;
}

export function EmptyStateIcon({ tone = 'default', small, children }: { tone?: EmptyStateTone; small?: boolean; children: ReactNode }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center border border-line-strong bg-panel',
        small ? 'size-9 rounded-lg [&>svg]:size-4' : 'size-11 rounded-xl [&>svg]:size-5',
        tone === 'danger' ? 'text-danger' : 'text-muted',
      )}
    >
      {children}
    </span>
  );
}

export function EmptyState({ icon, illustration, illustrationAlt, size = 'md', tone = 'default', title, description, detail, action, hint, className }: EmptyStateProps) {
  const art = typeof illustration === 'string' ? <PlushArt src={illustration} alt={illustrationAlt ?? ''} size={size} /> : illustration;
  const small = size === 'sm';
  return (
    <div data-empty-state={tone} className={cn('flex flex-col items-center justify-center gap-3 px-6 py-12 text-center', art != null && !small && 'gap-4', small && 'py-6', className)}>
      {art ? (
        <div className="mb-1">{art}</div>
      ) : (
        icon && (
          <EmptyStateIcon tone={tone} small={small}>
            {icon}
          </EmptyStateIcon>
        )
      )}
      <div>
        <h3 className={cn('font-semibold text-balance text-ink', small ? 'text-sm' : 'text-[15px] leading-[22px]')}>{title}</h3>
        {description && <p className={cn('mx-auto mt-1 max-w-sm text-pretty text-muted', small ? 'text-small' : 'text-sm')}>{description}</p>}
        {detail && <p className="mt-1.5 font-mono text-xs break-all text-subtle">{detail}</p>}
      </div>
      {action && <div className="flex flex-wrap items-center justify-center gap-2">{action}</div>}
      {hint && <p className="text-small text-subtle">{hint}</p>}
    </div>
  );
}
