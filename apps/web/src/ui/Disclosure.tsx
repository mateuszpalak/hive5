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
  /** a short state next to the title (a chip, a count), visible while collapsed */
  trailing?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  /** remember open / closed on this device under this key */
  storageKey?: string;
  className?: string;
}

/**
 * A titled section that folds (the option groups of a conversation's details dialog). The whole heading row is the
 * toggle; `trailing` keeps the section's state readable while it is folded.
 */
export function Disclosure({ title, trailing, children, defaultOpen = false, storageKey, className }: DisclosureProps) {
  const [open, setOpen] = useState(() => readStored(storageKey, defaultOpen));
  const id = useId();
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!storageKey) return;
    try {
      localStorage.setItem(KEY + storageKey, next ? '1' : '0');
    } catch {
      /* storage unavailable (private mode) */
    }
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
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {trailing && <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-muted">{trailing}</span>}
        </button>
      </h3>
      <Collapse id={id} open={open}>
        <div className="pt-1 pb-3">{children}</div>
      </Collapse>
    </section>
  );
}
