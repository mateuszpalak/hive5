import type { ReactNode } from 'react';
import { CircleSlash, Coins, Globe, IdCard, Rocket } from 'lucide-react';
import type { ApprovalRisk, ApprovalRiskTrait } from '@hive/contracts';
import { Badge } from './Badge';
import { cn } from './cn';
import { uiMessages } from './messages';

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
  const { t } = uiMessages.useT();
  if (!risk || risk.traits.length === 0) return null;
  return (
    <ul className={cn('flex flex-wrap gap-1', className)} aria-label={risk.level === 'high' ? t('risk.high') : t('risk.traits')}>
      {risk.traits.map((tr) => (
        <li key={tr} title={t(`risk.hint.${tr}`)}>
          {/* docs/DESIGN.md: neutral chips, red only for the severe traits; amber is reserved for "waiting" */}
          <Badge tone={SEVERE.includes(tr) ? 'danger' : 'neutral'} className={SEVERE.includes(tr) ? undefined : 'text-fg/85 [&>svg]:text-muted'}>
            {ICON[tr]}
            {t(`risk.label.${tr}`)}
            <span className="sr-only">: {t(`risk.hint.${tr}`)}</span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}
