import type { ReactNode } from 'react';
import { CircleSlash, Coins, Globe, IdCard, Rocket } from 'lucide-react';
import { APPROVAL_RISK_HINT, APPROVAL_RISK_LABEL, type ApprovalRisk, type ApprovalRiskTrait } from '@hive/contracts';
import { cn } from './cn';

const ICON: Record<ApprovalRiskTrait, ReactNode> = {
  production: <Rocket />,
  irreversible: <CircleSlash />,
  external: <Globe />,
  cost: <Coins />,
  personal_data: <IdCard />,
};

/** high-risk traits read as danger; the others as a calm honey warning */
const SEVERE: ApprovalRiskTrait[] = ['production', 'irreversible'];

/**
 * Risk traits of an agent approval as chips (rules: @hive/contracts approval-risk.ts). Renders
 * nothing for a low-risk call. Shared by the chat card, the run / agent pages, Pulpit and Skrzynka.
 */
export function RiskChips({ risk, className }: { risk: ApprovalRisk | null | undefined; className?: string }) {
  if (!risk || risk.traits.length === 0) return null;
  return (
    <ul className={cn('flex flex-wrap gap-1', className)} aria-label={risk.level === 'high' ? 'Wysokie ryzyko' : 'Cechy ryzyka'}>
      {risk.traits.map((t) => (
        <li
          key={t}
          title={APPROVAL_RISK_HINT[t]}
          className={cn(
            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset [&>svg]:size-3 [&>svg]:shrink-0',
            SEVERE.includes(t)
              ? 'bg-danger-soft/70 text-danger ring-danger/25'
              : 'bg-accent-soft/70 text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))] ring-warning/25',
          )}
        >
          {ICON[t]}
          {APPROVAL_RISK_LABEL[t]}
          <span className="sr-only">: {APPROVAL_RISK_HINT[t]}</span>
        </li>
      ))}
    </ul>
  );
}
