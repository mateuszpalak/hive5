import type { ReactNode, Ref } from 'react';

/** The title and lead of an onboarding step (Nunito: the first run is a brand moment, D68), then its content. */
export function StepFrame({ title, lead, art, headingRef, children }: { title: ReactNode; lead?: ReactNode; art?: ReactNode; headingRef: Ref<HTMLHeadingElement>; children?: ReactNode }) {
  return (
    <div className="space-y-6">
      {art}
      <div className="space-y-2">
        <h1 ref={headingRef} tabIndex={-1} className="font-display text-2xl font-extrabold text-balance outline-none sm:text-3xl">
          {title}
        </h1>
        {lead && <p className="max-w-prose text-base text-pretty text-muted">{lead}</p>}
      </div>
      {children}
    </div>
  );
}
