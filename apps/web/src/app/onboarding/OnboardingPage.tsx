import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { completeOnboardingFlowPatch, type OnboardingFlowStep, type SkippableOnboardingStep, errorMessage } from '@hive/contracts';
import { slotEntries } from '@/lib/slots';
import type { OnboardingStepSlotProps } from '@/module-api';
import { Button, FullPageSpinner, toast } from '@/ui';
import { BrandGlow } from '../brand/BrandBackdrop';
import { useSession } from '../session';
import { onboardingMessages } from './messages';
import { canSkip, planOnboarding, skipRest } from './steps';
import { OnboardingHeader, StepPills } from './OnboardingHeader';
import { DoneActions, DoneStep, ProjectStep, TeamStep, WelcomeStep, type StepStatus } from './OnboardingSteps';
import { StepFrame } from './StepFrame';
import { onboardingKeys, useOnboardingFacts, type OnboardingFacts } from './use-onboarding-facts';

const SLOT_STEPS = { device: 'onboarding.device', ai: 'onboarding.ai', agents: 'onboarding.agents' } as const;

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

  useEffect(() => {
    if (plan || facts.isPending) return;
    setPlan(planFrom(facts.data, { mode, role: org.role, hasCurrentProject: project !== null }));
  }, [plan, facts.isPending, facts.data, mode, org.role, project]);

  const step = plan?.[index];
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
      toast.error(t('saveFailed'), { description: errorMessage(err) });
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
        <StepFrame title={t(`${step}.title`)} lead={t(`${step}.body`)} wide={step === 'agents'} headingRef={headingRef}>
          <SlotStep {...slotProps} />
        </StepFrame>
      ) : null;
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-bg text-ink safe-area-pad" data-testid="onboarding" data-step={step}>
      <BrandGlow />
      <OnboardingHeader plan={plan} index={index} finishing={finishing} finishLater={finishLater} />
      {plan.length > 1 && (
        <div className="relative shrink-0 px-4 pt-6">
          <StepPills plan={plan} index={index} skipped={skipped} />
        </div>
      )}

      <main className="relative min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div key={step} className="mx-auto w-full max-w-[47.5rem] px-4 pt-6 pb-10 motion-pop sm:pt-11">
          {body}
        </div>
      </main>

      <footer className="relative shrink-0 bg-bg px-4 sm:px-6">
        {step === 'done' ? (
          <div className="mx-auto flex w-full max-w-[47.5rem] items-center gap-2 border-t border-line py-3.5">
            <DoneActions finishing={finishing} onFinish={(to) => void finish(to)} />
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-[47.5rem] items-center gap-2 border-t border-line py-3.5">
            {index > 0 && mode === 'flow' && (
              <Button variant="secondary" size="lg" icon={<ArrowLeft className="size-4" />} aria-label={t('back')} onClick={back} disabled={status.busy} className="max-sm:px-2">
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
        {mode === 'flow' && step !== 'done' && <p className="pb-3 text-center text-small text-subtle max-sm:hidden">{t('skippedNote')}</p>}
      </footer>
    </div>
  );
}

export type { StepStatus };
