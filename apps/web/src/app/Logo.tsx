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
      <path d="M32 6l22 12.7v25.4L32 58 10 44.1V18.7z" fill={`url(#${id})`} />
      <path d="M32 21l10.4 6v12L32 45l-10.4-6V27z" fill="#16181d" />
    </svg>
  );
}
