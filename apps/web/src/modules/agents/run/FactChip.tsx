import type { ReactNode } from 'react';

export function FactChip({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <span title={title} className="inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-xs border border-line px-2 text-small text-ink">
      <span className="shrink-0 text-subtle">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
