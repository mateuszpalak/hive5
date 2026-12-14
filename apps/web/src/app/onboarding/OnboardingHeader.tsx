import { Check } from 'lucide-react';
import type { OnboardingFlowStep } from '@hive/contracts';
import { Button, cn } from '@/ui';
import { LogoTile } from '../brand/LogoTile';
import { onboardingMessages } from './messages';
import { progressOf } from './steps';

interface HeaderProps {
  plan: readonly OnboardingFlowStep[];
  index: number;
  finishing: boolean;
  finishLater: (() => void) | null;
}

function progressText(t: ReturnType<typeof onboardingMessages.useT>['t'], plan: readonly OnboardingFlowStep[], index: number): string {
  const step = plan[index];
  if (step === 'welcome') return t('progress.welcome');
  if (step === 'done') return t('progress.done');
  const p = progressOf(plan, index);
  return t('progress', { current: p.current, total: p.total });
}

function PhoneProgress({ plan, index, text }: { plan: readonly OnboardingFlowStep[]; index: number; text: string }) {
  const { t } = onboardingMessages.useT();
  const step = plan[index];
  const counted = plan.filter((s) => s !== 'welcome' && s !== 'done');
  const progress = progressOf(plan, index);
  return (
    <div className="ml-auto flex min-w-0 items-center gap-3 sm:hidden">
      <span className="text-xs whitespace-nowrap text-muted tabular-nums" aria-hidden>
        {text}
      </span>
      <ol aria-label={t('label')} className="flex w-24 items-center gap-1">
        {counted.map((s, i) => {
          const reached = i < progress.current || step === 'done';
          const current = s === step;
          return (
            <li key={s} aria-current={current ? 'step' : undefined} className="h-1 flex-1">
              <span className={cn('block h-full rounded-full transition-colors duration-(--motion-slow)', reached ? 'bg-honey' : 'bg-line-strong')} />
              <span className="sr-only">
                {t(`step.${s}`)}
                {current ? `, ${text}` : ''}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function StepPills({ plan, index, skipped }: { plan: readonly OnboardingFlowStep[]; index: number; skipped: readonly OnboardingFlowStep[] }) {
  const { t } = onboardingMessages.useT();
  const counted: readonly OnboardingFlowStep[] = plan.filter((s) => s !== 'welcome' && s !== 'done');
  return (
    <ol aria-label={t('label')} className="flex flex-wrap items-center justify-center gap-1.5 max-sm:hidden">
      {plan.map((s, i) => {
        const done = i < index && !skipped.includes(s);
        const current = i === index;
        const number = counted.indexOf(s) + 1;
        return (
          <li key={s} className="flex items-center gap-1.5">
            <span
              aria-current={current ? 'step' : undefined}
              className={cn(
                'inline-flex h-control-sm items-center gap-1.5 rounded-full border px-2.5 text-small whitespace-nowrap',
                current ? 'border-line-strong bg-selected font-medium text-ink' : 'border-line',
                done ? 'text-ink' : !current && 'text-muted',
              )}
            >
              {(done || number > 0) && (
                <span aria-hidden className={cn('font-mono text-xs', done ? 'text-done' : current ? 'text-ink' : 'text-subtle')}>
                  {done ? <Check className="size-3" strokeWidth={2.5} /> : number}
                </span>
              )}
              {t(`step.${s}`)}
              {done && <span className="sr-only">{t('stepDone')}</span>}
            </span>
            {i < plan.length - 1 && <span aria-hidden className="h-px w-3.5 bg-line-strong" />}
          </li>
        );
      })}
    </ol>
  );
}

export function OnboardingHeader({ plan, index, finishing, finishLater }: HeaderProps) {
  const { t } = onboardingMessages.useT();
  const text = progressText(t, plan, index);
  const counted = plan.filter((s) => s !== 'welcome' && s !== 'done');
  return (
    <header className="titlebar-pad relative flex h-16 shrink-0 items-center gap-3 px-4 sm:px-8">
      <LogoTile />
      <span className="font-semibold">Hive5</span>
      {counted.length > 1 && <PhoneProgress plan={plan} index={index} text={text} />}
      <span className="ml-auto text-muted max-sm:hidden">{counted.length > 1 ? text : null}</span>
      {finishLater && (
        <Button variant="ghost" size="sm" className="max-sm:hidden" title={t('skipRestTitle')} onClick={finishLater} disabled={finishing}>
          {t('skipRest')}
        </Button>
      )}
    </header>
  );
}
