import { useId, type ReactNode } from 'react';
import { useRouter } from '@tanstack/react-router';
import { cn } from '@/ui';
import type { LoadTone } from './format';
import type { StatusBarItemId } from './settings';

export const WARN_INK = 'text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))]';

export const LOAD_INK: Record<LoadTone, string> = { ok: '', high: WARN_INK, critical: 'text-danger' };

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
  item: StatusBarItemId | 'decisions' | 'auto-decided';
}) {
  const router = useRouter();
  const tipId = useId();
  const cls = cn(
    'group/item relative inline-flex h-full shrink-0 items-center gap-1.5 px-1.5 whitespace-nowrap transition-colors duration-150 hover:bg-selected hover:text-ink focus-visible:bg-selected focus-visible:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none [&_svg]:size-3 [&_svg]:shrink-0',
    className,
  );
  const tipEl = (
    <span
      role="tooltip"
      id={tipId}
      className={cn(
        'pointer-events-none absolute bottom-full z-50 mb-1.5 w-max max-w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-line-strong bg-island px-2.5 py-1.5 text-left font-sans text-xs leading-relaxed whitespace-pre-line text-ink opacity-0 shadow-pop transition-opacity duration-150 group-hover/item:opacity-100 group-hover/item:delay-300 group-focus-visible/item:opacity-100',
        align === 'end' ? 'right-0' : 'left-0',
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
    <button type="button" aria-label={label} aria-describedby={tipId} data-status-item={item} className={cls} onClick={onClick}>
      {children}
      {tipEl}
    </button>
  );
}
