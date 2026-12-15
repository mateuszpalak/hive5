import type { ReactNode } from 'react';
import { cn } from '@/ui';

export function FactChip({ label, title, interactive = false, children }: { label: string; title?: string; interactive?: boolean; children: ReactNode }) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-xs border border-line px-2 text-small text-ink',
        interactive && 'transition-colors hover:border-line-strong hover:bg-selected',
      )}
    >
      <span className="shrink-0 text-subtle">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
