import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn, Collapse } from '@/ui';

export function PanelFold({ title, summary, defaultOpen = false, children }: { title: string; summary?: string | undefined; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex min-h-6 w-full items-center gap-1 rounded-sm px-2 text-left text-xs font-medium text-subtle transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch"
      >
        <span className="shrink-0">
          {title}
          {summary && ':'}
        </span>
        {summary && <span className="min-w-0 truncate text-ink">{summary}</span>}
        <ChevronRight aria-hidden className={cn('size-3 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
      </button>
      <Collapse id={id} open={open} className="pt-0.5">
        {children}
      </Collapse>
    </div>
  );
}
