import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from './cn';
import { Collapse } from './motion';

const KEY = 'hive.disclosure.';

function readStored(key: string | undefined, fallback: boolean): boolean {
  if (!key) return fallback;
  try {
    const v = localStorage.getItem(KEY + key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

export interface DisclosureProps {
  title: ReactNode;
  summary?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  storageKey?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

export function Disclosure({ title, summary, trailing, children, defaultOpen = false, storageKey, open: controlledOpen, onOpenChange, className }: DisclosureProps) {
  const [ownOpen, setOwnOpen] = useState(() => readStored(storageKey, defaultOpen));
  const open = controlledOpen ?? ownOpen;
  const id = useId();
  const toggle = () => {
    const next = !open;
    setOwnOpen(next);
    onOpenChange?.(next);
    if (!storageKey) return;
    try {
      localStorage.setItem(KEY + storageKey, next ? '1' : '0');
    } catch {}
  };
  return (
    <section className={cn('min-w-0', className)} data-open={open || undefined}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
          className="group flex min-h-control-md w-full items-center gap-2 rounded-lg text-left text-sm font-semibold text-fg outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden
            className={cn('size-4 shrink-0 text-subtle transition-transform duration-(--motion-layout) ease-layout group-hover:text-fg motion-reduce:transition-none', open && 'rotate-90')}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{title}</span>
            {summary && <span className="block text-xs font-normal text-pretty text-muted">{summary}</span>}
          </span>
          {trailing && <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-muted">{trailing}</span>}
        </button>
      </h3>
      <Collapse id={id} open={open}>
        <div className="pt-1 pb-3">{children}</div>
      </Collapse>
    </section>
  );
}
