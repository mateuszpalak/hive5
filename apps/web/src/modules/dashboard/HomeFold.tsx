import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn, Collapse } from '@/ui';

const STORAGE_PREFIX = 'hive.home.fold.';

function storedChoice(key: string | undefined): boolean | null {
  if (!key) return null;
  try {
    const saved = localStorage.getItem(STORAGE_PREFIX + key);
    return saved === null ? null : saved === 'open';
  } catch {
    return null;
  }
}

function storeChoice(key: string, open: boolean) {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, open ? 'open' : 'closed');
  } catch {
    return;
  }
}

export interface HomeFoldProps {
  title: string;
  summary: (open: boolean) => ReactNode;
  openByDefault?: boolean;
  rememberAs?: string;
  children: ReactNode;
}

export function HomeFold({ title, summary, openByDefault = false, rememberAs, children }: HomeFoldProps) {
  const headingId = useId();
  const bodyId = useId();
  const [open, setOpen] = useState(() => storedChoice(rememberAs) ?? openByDefault);
  const [lastDefault, setLastDefault] = useState(openByDefault);
  if (lastDefault !== openByDefault) {
    setLastDefault(openByDefault);
    setOpen(openByDefault);
  }
  const toggle = () => {
    setOpen(!open);
    if (rememberAs) storeChoice(rememberAs, !open);
  };
  return (
    <section aria-labelledby={headingId} className="-my-2.5 min-w-0 border-t border-line pt-2.5">
      <div className="relative flex min-h-control-lg flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={headingId} className="text-sm font-semibold text-ink">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={toggle}
            className="flex min-h-control-sm items-center gap-1.5 text-left outline-none after:absolute after:inset-0 after:rounded-xs focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {title}
            <ChevronDown aria-hidden className={cn('size-4 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
          </button>
        </h2>
        {summary(open)}
      </div>
      <Collapse id={bodyId} open={open} className="min-w-0 pb-2.5">
        {children}
      </Collapse>
    </section>
  );
}
