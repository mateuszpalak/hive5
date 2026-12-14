import { useRef, type ReactNode } from 'react';
import { cn } from './cn';
import { pillClass } from './NavTabs';

type TabsVariant = 'underline' | 'pill' | 'segmented';

const LIST: Record<TabsVariant, string> = {
  underline: 'gap-1 border-b border-line',
  pill: 'gap-1.5',
  segmented: 'w-fit gap-0.5 rounded-md border border-line p-0.5',
};

function tabClass(variant: TabsVariant, selected: boolean): string {
  if (variant === 'pill') return pillClass(selected);
  if (variant === 'segmented')
    return cn(
      'flex h-control-sm shrink-0 items-center gap-1.5 rounded-[5px] px-2.5 text-small whitespace-nowrap transition-colors [&>svg]:size-3.5',
      selected ? 'bg-selected text-ink' : 'text-muted hover:text-ink',
    );
  return cn(
    'flex shrink-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap transition-colors [&>svg]:size-4',
    '-mb-px h-control-lg border-b-2 px-3 pointer-coarse:h-control-md',
    selected ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink',
  );
}

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
}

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
  variant?: TabsVariant;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div role="tablist" className={cn('flex overflow-x-auto scrollbar-thin', LIST[variant], className)}>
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
            className={tabClass(variant, selected)}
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
