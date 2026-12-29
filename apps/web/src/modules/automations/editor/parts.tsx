import type { ReactNode } from 'react';
import { XCircle } from 'lucide-react';
import { cn } from '@/ui';
import type { Draft } from '../logic';

export type UpdateDraft = (patch: Partial<Draft>) => void;

export function SectionHeading({ title, description, divided, children }: { title: ReactNode; description?: ReactNode; divided?: boolean; children?: ReactNode }) {
  return (
    <div className={cn('flex flex-wrap items-end gap-x-3 gap-y-1', divided && 'border-t border-line pt-3.5')}>
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] leading-snug font-semibold">{title}</h2>
        {description && <p className="text-small text-muted">{description}</p>}
      </div>
      {children}
    </div>
  );
}

export function FieldErrorText({ text, className }: { text: string; className?: string }) {
  return (
    <p role="alert" className={cn('flex items-start gap-1.5 text-xs text-ink', className)}>
      <XCircle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden />
      <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}
