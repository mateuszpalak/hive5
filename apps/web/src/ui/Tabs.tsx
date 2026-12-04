import { useRef, type ReactNode } from 'react';
import { cn } from './cn';
import { pillClass } from './NavTabs';

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
}

/**
 * Controlled tab bar (roving focus with ←/→). Render the panel yourself based on `value`.
 * `pill` is the same pill as the section tabs (`NavTabs`, D69); it also serves small sets of filter
 * choices in a `SectionToolbar`.
 */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  className,
  variant = 'underline',
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  className?: string;
  variant?: 'underline' | 'pill';
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div role="tablist" className={cn('flex overflow-x-auto scrollbar-thin', variant === 'underline' ? 'gap-1 border-b border-border' : 'gap-1.5', className)}>
      {items.map((it, i) => {
        const selected = it.id === value;
        return (
          <button
            key={it.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            type="button"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(it.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              const next = (i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
              refs.current[next]?.focus();
              onChange(items[next]!.id);
            }}
            className={
              variant === 'underline'
                ? cn(
                    'flex shrink-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap transition-colors [&>svg]:size-4',
                    '-mb-px h-control-lg border-b-2 px-3 pointer-coarse:h-control-md',
                    selected ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg',
                  )
                : pillClass(selected)
            }
          >
            {it.icon}
            {it.label}
            {it.badge}
          </button>
        );
      })}
    </div>
  );
}
