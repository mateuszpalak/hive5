import { useId } from 'react';
import { cn } from '@/ui';

export function Logo({ className }: { className?: string }) {
  const id = `hive-logo${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg viewBox="0 0 64 64" className={cn('size-8', className)} aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fbbf24" />
          <stop offset="1" stopColor="#f59e0b" />
        </linearGradient>
      </defs>
      <polygon points="32,7.6 57.7,26.3 47.9,56.4 16.1,56.4 6.3,26.3" fill={`url(#${id})`} />
      <polygon points="32,21.9 44.1,30.7 39.5,44.9 24.5,44.9 19.9,30.7" fill="var(--color-sidebar, #18160f)" />
    </svg>
  );
}
