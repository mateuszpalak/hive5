import { useMemo, useState } from 'react';
import type { WizardProps } from '@/ui';
import { useNameLookup } from '../detail/DefinitionPanel';
import { variablesFor, type Draft } from '../logic';
import { automationsMessages } from '../messages';
import { ActionsSection } from './ActionsSection';
import { CheckStep } from './CheckStep';
import { FilterEditor } from './FilterEditor';
import { FieldErrorText } from './parts';
import { STEPS, errorsOf, firstStepWithError, suggestName, wizardErrors, type StepId } from './steps';
import { TriggerSection } from './TriggerFields';
import type { useDraft } from './use-draft';
import { wizardMessages } from './wizard.messages';

const { t: tr } = automationsMessages;
const { t } = wizardMessages;

type Editor = ReturnType<typeof useDraft>;

export function useAutomationWizard(editor: Editor, id?: string): WizardProps<StepId> {
  const { baseline, setDraft, update, options } = editor;
  const lookup = useNameLookup();
  const [step, setStep] = useState<StepId>('when');
  const [checked, setChecked] = useState<ReadonlySet<StepId>>(new Set());
  const [nameEdited, setNameEdited] = useState(!!id);

  const draft: Draft = nameEdited ? editor.draft : { ...editor.draft, name: suggestName(editor.draft, baseline, options, lookup) };
  const errors = wizardErrors(draft, options);
  const shown = Object.fromEntries(Object.entries(errors).filter(([key]) => STEPS.some((s) => checked.has(s) && errorsOf(s, { [key]: errors[key]! }).length > 0)));
  const steps = useMemo(
    () => [
      { id: 'when' as const, label: t('step.when'), title: t('step.when.title'), description: t('step.when.description') },
      { id: 'what' as const, label: t('step.what'), title: t('step.what.title'), description: tr('runInOrderAnError') },
      { id: 'check' as const, label: t('step.check'), title: t('step.check.title') },
    ],
    [],
  );

  const next = () => {
    setChecked((done) => new Set(done).add(step));
    const following = STEPS[STEPS.indexOf(step) + 1];
    if (following && errorsOf(step, errors).length === 0) setStep(following);
  };
  const finish = () => {
    setChecked(new Set(STEPS));
    const wrong = firstStepWithError(errors);
    if (wrong) setStep(wrong);
    else void editor.save(draft);
  };

  return {
    steps,
    current: step,
    onStep: setStep,
    onNext: next,
    onFinish: finish,
    finishLabel: id ? tr('save') : tr('createAutomation'),
    busy: editor.saving,
    children: (
      <>
        {step === 'when' && (
          <div className="flex flex-col gap-5">
            <TriggerSection draft={draft} update={update} options={options} errors={shown} wizard />
            {draft.triggerKind !== 'schedule' && <FilterEditor draft={draft} update={update} error={shown['filter']} variables={variablesFor(draft, options)} />}
          </div>
        )}
        {step === 'what' && <ActionsSection draft={draft} update={update} setDraft={setDraft} options={options} errors={shown} wizard />}
        {step === 'check' && (
          <CheckStep
            draft={draft}
            update={update}
            setDraft={setDraft}
            options={options}
            errors={errors}
            nameSuggested={!nameEdited}
            creating={!id}
            onStep={setStep}
            onName={(name) => {
              setNameEdited(true);
              update({ name });
            }}
          />
        )}
        {editor.serverError && <FieldErrorText text={editor.serverError} className="text-sm" />}
      </>
    ),
  };
}
