import type { ReactNode, Ref } from 'react';
import { cn } from '@/ui';

export function StepFrame({
  title,
  lead,
  art,
  wide = false,
  headingRef,
  children,
}: {
  title: ReactNode;
  lead?: ReactNode;
  art?: ReactNode;
  wide?: boolean;
  headingRef: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-7">
      <div className="flex flex-col items-center gap-1.5 text-center">
        {art && <div className="mb-3">{art}</div>}
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl text-balance outline-none sm:text-3xl">
          {title}
        </h1>
        {lead && <p className="max-w-[36rem] text-base text-pretty text-muted">{lead}</p>}
      </div>
      <div className={cn('mx-auto w-full space-y-4', !wide && 'max-w-xl')}>{children}</div>
    </div>
  );
}
