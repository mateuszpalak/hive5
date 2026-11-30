import type { ReactNode } from 'react';
import { CircleSlash, Coins, Globe, IdCard, Rocket } from 'lucide-react';
import { APPROVAL_RISK_HINT, APPROVAL_RISK_LABEL, type ApprovalRisk, type ApprovalRiskTrait } from '@hive/contracts';
import { Badge } from './Badge';
import { cn } from './cn';

const ICON: Record<ApprovalRiskTrait, ReactNode> = {
  production: <Rocket />,
  irreversible: <CircleSlash />,
  external: <Globe />,
  cost: <Coins />,
  personal_data: <IdCard />,
};

/** high-risk traits read as danger; the others as neutral chips */
const SEVERE: ApprovalRiskTrait[] = ['production', 'irreversible'];

/**
 * Risk traits of an agent approval as chips (rules: @hive/contracts approval-risk.ts). Renders
 * nothing for a low-risk call. Shared by the chat card, the run / agent pages, the Dashboard and the Inbox.
 */
export function RiskChips({ risk, className }: { risk: ApprovalRisk | null | undefined; className?: string }) {
  if (!risk || risk.traits.length === 0) return null;
  return (
    <ul className={cn('flex flex-wrap gap-1', className)} aria-label={risk.level === 'high' ? 'Wysokie ryzyko' : 'Cechy ryzyka'}>
      {risk.traits.map((t) => (
        <li key={t} title={APPROVAL_RISK_HINT[t]}>
          {/* docs/DESIGN.md: neutral chips, red only for the severe traits; amber is reserved for "waiting" */}
          <Badge tone={SEVERE.includes(t) ? 'danger' : 'neutral'} className={SEVERE.includes(t) ? undefined : 'text-fg/85 [&>svg]:text-muted'}>
            {ICON[t]}
            {APPROVAL_RISK_LABEL[t]}
            <span className="sr-only">: {APPROVAL_RISK_HINT[t]}</span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}
