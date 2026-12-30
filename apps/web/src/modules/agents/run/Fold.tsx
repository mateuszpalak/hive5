import { useId, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { cn, Collapse } from '@/ui';

export function Fold({ title, summary, open, onToggle, children, testId }: { title: string; summary?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <section className="min-w-0" data-testid={testId}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="group flex min-h-control-md w-full items-center gap-2 rounded-md text-left text-small text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-touch"
      >
        <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="shrink-0 font-medium">{title}</span>
        {summary && <span className="min-w-0 text-xs text-subtle [overflow-wrap:anywhere]">{summary}</span>}
      </button>
      <Collapse id={id} open={open}>
        <div className="space-y-3 pt-2 pb-1">{children}</div>
      </Collapse>
    </section>
  );
}
