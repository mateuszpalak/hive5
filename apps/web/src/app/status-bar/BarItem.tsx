import { createContext, useContext, useId, useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react';
import { useRouter } from '@tanstack/react-router';
import { cn } from '@/ui';
import type { LoadTone } from './format';
import type { StatusBarItemId } from './settings';

export const WARN_INK = 'text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))]';

export const LOAD_INK: Record<LoadTone, string> = { ok: '', high: WARN_INK, critical: 'text-danger' };

export const LOAD_FILL: Record<LoadTone, string> = { ok: 'bg-muted', high: 'bg-warning', critical: 'bg-danger' };

export type BarVariant = 'bar' | 'menu';

export const BarLayout = createContext<BarVariant>('bar');

export function BarTitle({ children }: { children: ReactNode }) {
  if (useContext(BarLayout) === 'menu') return null;
  return <span className="@max-5xl:hidden">{children}</span>;
}

export function BarMeter({ label, percent, tone, level }: { label: string; percent: number; tone: LoadTone; level?: string }) {
  const inMenu = useContext(BarLayout) === 'menu';
  return (
    <span data-limit-level={level} className={cn('items-center gap-1.5', inMenu ? 'flex w-full gap-2.5' : 'inline-flex')}>
      <span className={cn(inMenu && 'w-28 shrink-0 truncate')}>{label}</span>
      <span aria-hidden className={cn('h-1 overflow-hidden rounded-full bg-line-strong', inMenu ? 'min-w-0 flex-1' : 'w-11 @max-4xl:hidden')}>
        <span className={cn('block h-full rounded-full', LOAD_FILL[tone])} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
      </span>
      <span className={cn('tabular-nums', tone === 'ok' ? 'text-ink' : cn('font-medium', LOAD_INK[tone]))}>{percent}%</span>
    </span>
  );
}

const BAR_ITEM =
  'relative inline-flex h-full shrink-0 items-center gap-3 px-2.5 whitespace-nowrap before:absolute before:left-0 before:h-3.5 before:w-px before:bg-line-strong first:before:hidden [&_svg]:size-3 [&_svg]:shrink-0';

const MENU_ITEM = 'flex min-h-6 w-full flex-col justify-center gap-1 rounded-md px-2 py-1 text-left';

export function BarItem({
  label,
  tip,
  to,
  onClick,
  align = 'start',
  className,
  children,
  item,
}: {
  label: string;
  tip: ReactNode;
  to?: string;
  onClick?: () => void;
  align?: 'start' | 'end';
  className?: string;
  children: ReactNode;
  item: StatusBarItemId | 'decisions';
}) {
  const router = useRouter();
  const tipId = useId();
  const inMenu = useContext(BarLayout) === 'menu';
  const [tipAt, setTipAt] = useState<CSSProperties>();
  const placeTip = (e: SyntheticEvent<HTMLElement>) => {
    if (!inMenu) return;
    const { left, top } = e.currentTarget.getBoundingClientRect();
    setTipAt({ left, bottom: window.innerHeight - top });
  };
  const placing = { onPointerEnter: placeTip, onFocus: placeTip };
  const cls = cn(
    'group/item transition-colors duration-150 hover:bg-selected hover:text-ink focus-visible:bg-selected focus-visible:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none',
    inMenu ? MENU_ITEM : BAR_ITEM,
    className,
  );
  const tipEl = (
    <span
      role="tooltip"
      id={tipId}
      style={tipAt}
      className={cn(
        'pointer-events-none bottom-full z-50 mb-1.5 w-max max-w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-line-strong bg-island px-2.5 py-1.5 text-left text-xs leading-relaxed whitespace-pre-line text-ink opacity-0 shadow-pop transition-opacity duration-150 group-hover/item:opacity-100 group-hover/item:delay-300 group-focus-visible/item:opacity-100',
        inMenu ? 'fixed' : cn('absolute', align === 'end' ? 'right-0' : 'left-0'),
      )}
    >
      {tip}
    </span>
  );
  if (to)
    return (
      <a
        href={to}
        aria-label={label}
        aria-describedby={tipId}
        data-status-item={item}
        className={cls}
        {...placing}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          router.history.push(to);
        }}
      >
        {children}
        {tipEl}
      </a>
    );
  return (
    <button type="button" aria-label={label} aria-describedby={tipId} data-status-item={item} className={cls} {...placing} onClick={onClick}>
      {children}
      {tipEl}
    </button>
  );
}
