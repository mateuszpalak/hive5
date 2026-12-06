import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { completeOnboardingFlowPatch, type OnboardingFlowStep, type SkippableOnboardingStep } from '@hive/contracts';
import { slotEntries } from '@/lib/slots';
import type { OnboardingStepSlotProps } from '@/module-api';
import { Button, cn, FullPageSpinner, toast } from '@/ui';
import { Logo } from '../Logo';
import { useSession } from '../session';
import { onboardingMessages } from './messages';
import { canSkip, planOnboarding, progressOf, skipRest } from './steps';
import { DoneActions, DoneStep, ProjectStep, TeamStep, WelcomeStep, type StepStatus } from './OnboardingSteps';
import { StepFrame } from './StepFrame';
import { onboardingKeys, useOnboardingFacts, type OnboardingFacts } from './use-onboarding-facts';

const SLOT_STEPS = { device: 'onboarding.device', ai: 'onboarding.ai', agents: 'onboarding.agents' } as const;

/** The plan from the facts: steps already done and steps without a module are left out (D76). */
function planFrom(facts: OnboardingFacts | undefined, input: { mode: 'flow' | 'project'; role: Parameters<typeof planOnboarding>[0]['role']; hasCurrentProject: boolean }): OnboardingFlowStep[] {
  return planOnboarding({
    ...input,
    available: {
      device: Boolean(slotEntries(SLOT_STEPS.device)[0]) && facts?.devices != null,
      ai: Boolean(slotEntries(SLOT_STEPS.ai)[0]) && facts?.claudeConnected != null,
      agents: Boolean(slotEntries(SLOT_STEPS.agents)[0]) && facts?.agents != null,
    },
    done: {
      device: (facts?.devices ?? 0) > 0,
      ai: facts?.claudeConnected === true,
      agents: (facts?.agents?.length ?? 0) > 0,
      team: facts?.team == null || facts.team > 0,
    },
  });
}

/**
 * D76: the first-run onboarding, full screen instead of the shell. `flow`: the whole stepped flow,
 * shown once per person after their first sign-in. `project`: only the project step, when the org has
 * no project left (the flow is already finished).
 */
export function OnboardingPage({ mode }: { mode: 'flow' | 'project' }) {
  const { t } = onboardingMessages.useT();
  const { org, project, updateSettings } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const facts = useOnboardingFacts(mode === 'flow');
  const [plan, setPlan] = useState<OnboardingFlowStep[] | null>(mode === 'project' ? ['project'] : null);
  const [index, setIndex] = useState(0);
  const [skipped, setSkipped] = useState<SkippableOnboardingStep[]>([]);
  const [status, setStatus] = useState<StepStatus>({ ready: false });
  const [finishing, setFinishing] = useState(false);
  const formId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstStep = useRef(true);

  // the plan is frozen once the facts are known: finishing a step must not make the progress jump
  useEffect(() => {
    if (plan || facts.isPending) return;
    setPlan(planFrom(facts.data, { mode, role: org.role, hasCurrentProject: project !== null }));
  }, [plan, facts.isPending, facts.data, mode, org.role, project]);

  const step = plan?.[index];
  // focus the heading of a new step (not of the first one: the page just opened)
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  const onStatus = useCallback(
    (next: StepStatus) => setStatus((prev) => (prev.ready === next.ready && prev.done === next.done && prev.busy === next.busy && prev.label === next.label ? prev : next)),
    [],
  );

  if (!plan || !step) return <FullPageSpinner label={t('label')} />;

  const last = index >= plan.length - 1;
  // a step starts not ready: reset before the next step mounts and reports its own status
  const go = (to: number) => {
    setStatus({ ready: false });
    setIndex(Math.max(0, Math.min(plan.length - 1, to)));
  };
  const next = () => {
    void qc.invalidateQueries({ queryKey: onboardingKeys.all });
    setSkipped((s) => s.filter((x) => x !== step));
    if (!last) go(index + 1);
  };
  const back = () => go(index - 1);
  const skip = () => {
    if (canSkip(step)) setSkipped((s) => (s.includes(step) ? s : [...s, step]));
    if (!last) go(index + 1);
  };
  const finish = async (to: string, rest: readonly SkippableOnboardingStep[] = []) => {
    setFinishing(true);
    try {
      await updateSettings(completeOnboardingFlowPatch([...skipped, ...rest]));
      router.history.push(to);
    } catch (err) {
      setFinishing(false);
      toast.error(t('saveFailed'), { description: (err as Error).message });
    }
  };
  const restSkippable = mode === 'flow' && step !== 'done' ? skipRest(plan, index) : null;
  const finishLater = restSkippable ? () => void finish(window.location.pathname === '/' ? '/dashboard' : window.location.pathname + window.location.search, restSkippable) : null;

  const slotProps: OnboardingStepSlotProps = { formId, onStatus, next };
  const SlotStep = step in SLOT_STEPS ? slotEntries(SLOT_STEPS[step as keyof typeof SLOT_STEPS])[0]?.component : undefined;

  let body: ReactNode;
  switch (step) {
    case 'welcome':
      body = <WelcomeStep {...slotProps} headingRef={headingRef} />;
      break;
    case 'project':
      body = <ProjectStep {...slotProps} headingRef={headingRef} again={mode === 'project'} />;
      break;
    case 'team':
      body = <TeamStep {...slotProps} headingRef={headingRef} />;
      break;
    case 'done':
      body = <DoneStep headingRef={headingRef} skipped={skipped} />;
      break;
    default:
      body = SlotStep ? (
        <StepFrame title={t(`${step}.title`)} lead={t(`${step}.body`)} headingRef={headingRef}>
          <SlotStep {...slotProps} />
        </StepFrame>
      ) : null;
  }

  const progress = progressOf(plan, index);
  const counted = plan.filter((s) => s !== 'welcome' && s !== 'done');
  const progressText = step === 'welcome' ? t('progress.welcome') : step === 'done' ? t('progress.done') : t('progress', { current: progress.current, total: progress.total });

  return (
    <div className="flex h-full min-h-0 flex-col bg-honeycomb safe-area-pad" data-testid="onboarding" data-step={step}>
      {/* titlebar-pad: room for the macOS traffic lights, like the app's top bar (styles.css) */}
      <header className="titlebar-pad flex h-14 shrink-0 items-center gap-3 px-4 sm:px-6">
        <Logo className="size-7 shrink-0" />
        <span className="font-display text-base font-extrabold">Hive5</span>
        {counted.length > 1 && (
          <div className="ml-auto flex min-w-0 items-center gap-3 sm:absolute sm:left-1/2 sm:ml-0 sm:-translate-x-1/2">
            <span className="text-xs whitespace-nowrap text-muted tabular-nums" aria-hidden>
              {progressText}
            </span>
            <ol aria-label={t('label')} className="flex w-24 items-center gap-1 sm:w-44">
              {counted.map((s, i) => {
                const reached = i < progress.current || step === 'done';
                const current = s === step;
                return (
                  <li key={s} aria-current={current ? 'step' : undefined} className="h-1 flex-1">
                    <span className={cn('block h-full rounded-full transition-colors duration-(--motion-slow)', reached ? 'bg-accent' : 'bg-fg/12')} />
                    <span className="sr-only">
                      {t(`step.${s}`)}
                      {current ? `, ${progressText}` : ''}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
        {finishLater && (
          <Button variant="ghost" size="sm" className="ml-auto max-sm:hidden" title={t('skipRestTitle')} onClick={finishLater} disabled={finishing}>
            {t('skipRest')}
          </Button>
        )}
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div key={step} className="mx-auto w-full max-w-xl px-4 pt-6 pb-10 motion-pop sm:pt-14">
          {body}
        </div>
      </main>

      {/* every step's actions sit here, at the bottom (D78), the last step's too */}
      <footer className="shrink-0 border-t border-border-faint bg-bg px-4 py-3 sm:px-6">
        {step === 'done' ? (
          <div className="mx-auto flex w-full max-w-xl items-center gap-2">
            <DoneActions finishing={finishing} onFinish={(to) => void finish(to)} />
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-xl items-center gap-2">
            {index > 0 && mode === 'flow' && (
              // on phones the arrow alone (the label stays its accessible name), so four actions fit one row
              <Button variant="ghost" icon={<ArrowLeft className="size-4" />} aria-label={t('back')} onClick={back} disabled={status.busy} className="max-sm:px-2">
                <span className="max-sm:sr-only">{t('back')}</span>
              </Button>
            )}
            <div className="ml-auto flex items-center gap-2">
              {finishLater && (
                <Button variant="ghost" className="sm:hidden" onClick={finishLater} disabled={finishing}>
                  {t('skipRest')}
                </Button>
              )}
              {canSkip(step) && !(status.done ?? status.ready) && (
                <Button variant="ghost" onClick={skip} disabled={status.busy}>
                  {t('skip')}
                </Button>
              )}
              <Button type="submit" form={formId} variant="primary" size="lg" disabled={!status.ready} loading={status.busy}>
                {status.label ?? (step === 'welcome' ? t('welcome.start') : t('continue'))}
              </Button>
            </div>
          </div>
        )}
      </footer>
    </div>
  );
}

export type { StepStatus };
