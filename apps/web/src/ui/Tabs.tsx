import { useId, useRef, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { spring } from './springs';
import { cn } from './cn';
import { pillClass } from './NavTabs';

type TabsVariant = 'underline' | 'pill' | 'segmented';

const INDICATOR: Record<TabsVariant, string | null> = {
  underline: 'absolute inset-x-0 bottom-0 h-0.5 bg-ink',
  pill: null,
  segmented: 'absolute inset-0 -z-10 rounded-[5px] bg-selected',
};

const LIST: Record<TabsVariant, string> = {
  underline: 'gap-1 border-b border-line',
  pill: 'gap-1.5',
  segmented: 'w-fit gap-0.5 rounded-md border border-line p-0.5',
};

function tabClass(variant: TabsVariant, selected: boolean): string {
  if (variant === 'pill') return pillClass(selected);
  if (variant === 'segmented')
    return cn(
      'relative isolate flex h-control-sm shrink-0 items-center gap-1.5 rounded-[5px] px-2.5 text-small whitespace-nowrap transition-colors [&>svg]:size-3.5',
      selected ? 'text-ink' : 'text-muted hover:text-ink',
    );
  return cn(
    'flex shrink-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap transition-colors [&>svg]:size-4',
    'relative -mb-px h-control-lg px-3 pointer-coarse:h-control-md',
    selected ? 'text-ink' : 'text-muted hover:text-ink',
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
  const indicatorId = useId();
  const indicator = INDICATOR[variant];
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
            {selected && indicator && <motion.span aria-hidden layoutId={indicatorId} transition={spring.noBounce} className={indicator} />}
          </button>
        );
      })}
    </div>
  );
}
