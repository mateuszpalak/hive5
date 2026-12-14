import { MessageSquareText } from 'lucide-react';
import { cn } from './cn';
import { statusLabel, type ShownStatus } from './status-line';

export function StatusMark({ status, className }: { status: ShownStatus | null | undefined; className?: string }) {
  if (!status) return null;
  const label = statusLabel(status);
  return (
    <span className={cn('inline-flex shrink-0 items-center text-[13px] leading-none', className)} title={label}>
      <MessageSquareText aria-hidden className="size-3.5 opacity-70" />
      <span className="sr-only">Status: {label}</span>
    </span>
  );
}

export function StatusText({ status, className, until = false }: { status: ShownStatus | null | undefined; className?: string; until?: boolean }) {
  if (!status) return null;
  const label = statusLabel(status);
  const tail = until ? label.slice(status.text.length) : '';
  return (
    <span className={cn('min-w-0 truncate', className)} title={label}>
      <span className="sr-only">Status: </span>
      {status.text}
      {tail && <span className="text-subtle">{tail}</span>}
    </span>
  );
}
