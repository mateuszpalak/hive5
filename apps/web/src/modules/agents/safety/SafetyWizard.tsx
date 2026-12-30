import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Button, ConfirmDialog, WizardDialog, type WizardStep } from '@/ui';
import { AutonomyFields, BrakeFields, GateFields, NetworkFields, type PartFieldsProps } from './fields';
import { DoneStep } from './DoneStep';
import { safetyMessages } from './messages';
import { brakeIsValid, gatesAreValid, SAFETY_PARTS, type SafetyPart } from './model';
import { PresetStep } from './PresetStep';
import { ReviewStep } from './ReviewStep';
import { useSafetySetup, type SafetySetup } from './use-safety-setup';
import { useAutonomyExceptions } from './use-exceptions';

type StepId = 'preset' | 'adjust' | SafetyPart | 'review' | 'done';

const PART_FIELDS = { autonomy: AutonomyFields, brake: BrakeFields, network: NetworkFields, gates: GateFields } as const;

function wizardSteps({ snapshot, choice, target }: SafetySetup, parts: readonly SafetyPart[]): WizardStep<StepId>[] {
  const { t } = safetyMessages;
  const brakeValid = !target || brakeIsValid(target);
  const gatesValid = !target || gatesAreValid(target);
  const partValid = { autonomy: true, brake: brakeValid, network: true, gates: gatesValid };
  const custom = parts.map((part) => ({ id: part, label: t(`part.${part}`), title: t(`step.${part}.title`), description: t(`step.${part}.lead`), valid: partValid[part] }));
  const together = { id: 'adjust' as const, label: t('step.adjust'), title: t('step.adjust.title'), description: t('step.adjust.lead'), valid: brakeValid && gatesValid };
  return [
    { id: 'preset', label: t('step.preset'), title: t('step.preset.title'), description: t('step.preset.lead'), valid: snapshot !== null && choice !== null },
    ...(choice === 'custom' ? custom : [together]),
    { id: 'review', label: t('step.review'), title: t('step.review.title'), description: t('step.review.lead') },
    { id: 'done', label: t('step.done'), title: t('step.done.title'), description: t('step.done.lead') },
  ];
}

function AdjustStep({ parts, ...props }: PartFieldsProps & { parts: readonly SafetyPart[] }) {
  const { t } = safetyMessages.useT();
  return (
    <div className="divide-y divide-line">
      {parts.map((part) => {
        const Fields = PART_FIELDS[part];
        return (
          <section key={part} aria-label={t(`part.${part}`)} className="space-y-3 py-4 first:pt-0 last:pb-0">
            <h4 className="text-sm font-semibold">{t(`part.${part}`)}</h4>
            <Fields {...props} />
          </section>
        );
      })}
    </div>
  );
}

export function SafetyWizard({ onClose }: { onClose: () => void }) {
  const { t } = safetyMessages.useT();
  const navigate = useNavigate();
  const setup = useSafetySetup();
  const [step, setStep] = useState<StepId>('preset');
  const [leaving, setLeaving] = useState(false);
  const exceptions = useAutonomyExceptions(step !== 'preset');
  const { snapshot, current, target, pending, busy } = setup;
  const parts = SAFETY_PARTS.filter((part) => part !== 'gates' || snapshot?.gates);
  const steps = wizardSteps(setup, parts);
  const nothingToSave = step === 'review' && pending.length === 0;

  const next = async () => {
    if (step === 'preset') setup.start();
    if (step === 'review') {
      if (nothingToSave) return onClose();
      if (!(await setup.save())) return;
    }
    const following = steps[steps.findIndex((s) => s.id === step) + 1];
    if (following) setStep(following.id);
  };
  const requestClose = () => {
    if (busy) return;
    if (step !== 'preset' && step !== 'done' && pending.length > 0) setLeaving(true);
    else onClose();
  };
  const openPanel = (tab: string) => {
    onClose();
    void navigate({ to: '/settings', search: { tab } } as never);
  };
  const saveLabel = nothingToSave ? t('close') : Object.keys(setup.saved).length > 0 ? t('review.saveRest') : t('review.save');
  const Fields = step === 'autonomy' || step === 'brake' || step === 'network' || step === 'gates' ? PART_FIELDS[step] : null;

  return (
    <>
      <WizardDialog
        open
        onClose={requestClose}
        persistent={busy}
        title={t('title')}
        steps={steps}
        current={step}
        onStep={setStep}
        onNext={() => void next()}
        onFinish={onClose}
        finishLabel={t('close')}
        busy={busy}
        {...(step === 'review' ? { nextLabel: saveLabel } : {})}
      >
        {step === 'preset' && <PresetStep setup={setup} />}
        {current && target && (
          <>
            {step === 'adjust' && <AdjustStep parts={parts} current={current} target={target} onChange={setup.change} />}
            {Fields && <Fields current={current} target={target} onChange={setup.change} />}
            {step === 'review' && <ReviewStep setup={setup} parts={parts} exceptions={exceptions} />}
            {step === 'done' && <DoneStep saved={setup.saved} parts={parts} onOpen={openPanel} />}
          </>
        )}
        {step === 'preset' && setup.loadError && (
          <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 text-sm">
            <p>
              <span className="font-medium text-danger">{t('loadFailed')}</span> <span className="text-muted">{setup.loadError}</span>
            </p>
            <Button size="sm" variant="secondary" onClick={setup.load}>
              {t('tryAgain')}
            </Button>
          </div>
        )}
      </WizardDialog>
      <ConfirmDialog
        open={leaving}
        onClose={() => setLeaving(false)}
        onConfirm={onClose}
        danger
        title={t('leave.title')}
        description={t('leave.description', { parts: pending.map((part) => t(`part.${part}`)).join(', ') })}
        confirmLabel={t('leave.confirm')}
      />
    </>
  );
}
