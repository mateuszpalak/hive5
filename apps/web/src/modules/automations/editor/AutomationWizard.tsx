import { useMemo, useState } from 'react';
import { useBreadcrumbTail } from '@/shell';
import { Badge, Button, Wizard } from '@/ui';
import { useNameLookup } from '../detail/DefinitionPanel';
import { variablesFor, type Draft } from '../logic';
import { automationsMessages } from '../messages';
import { automationPageMessages } from '../page.messages';
import { ActionsSection } from './ActionsSection';
import { CheckStep } from './CheckStep';
import { EditorHeader } from './EditorHeader';
import { FilterEditor } from './FilterEditor';
import { FieldErrorText } from './parts';
import { STEPS, errorsOf, firstStepWithError, suggestName, wizardErrors, type StepId } from './steps';
import { TriggerSection } from './TriggerFields';
import { useDraft } from './use-draft';
import { wizardMessages } from './wizard.messages';

const { t: tr } = automationsMessages;
const { t } = wizardMessages;

function LeftEmpty({ fields }: { fields: readonly string[] }) {
  if (fields.length === 0) return null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
      <Badge tone="warning">{t('needsSetup')}</Badge>
      {t('leftEmpty', { fields: fields.join(', ') })}
    </p>
  );
}

export function AutomationWizard({ start, id, missing = [] }: { start: Draft; id?: string; missing?: readonly string[] }) {
  const editor = useDraft(start, id);
  const { baseline, setDraft, update, options, leave } = editor;
  const lookup = useNameLookup();
  const [step, setStep] = useState<StepId>('when');
  const [checked, setChecked] = useState<ReadonlySet<StepId>>(new Set());
  const [nameEdited, setNameEdited] = useState(!!id);

  const draft: Draft = nameEdited ? editor.draft : { ...editor.draft, name: suggestName(editor.draft, baseline, options, lookup) };
  const errors = wizardErrors(draft, options);
  const shown = Object.fromEntries(Object.entries(errors).filter(([key]) => STEPS.some((s) => checked.has(s) && errorsOf(s, { [key]: errors[key]! }).length > 0)));
  const title = id ? t('setUp') : tr('newAutomation');
  useBreadcrumbTail(...(id ? [{ label: baseline.name, to: '/automations/$automationId', params: { automationId: id } }, title] : [title]));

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

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-4 py-4 sm:px-6 sm:py-6 sm:pb-12">
        <EditorHeader title={title} subtitle={baseline.name || tr('triggerActions')} onLeave={leave}>
          <Button variant="ghost" className="max-md:hidden" onClick={leave}>
            {automationPageMessages.t('cancel')}
          </Button>
        </EditorHeader>
        <LeftEmpty fields={missing} />
        <Wizard steps={steps} current={step} onStep={setStep} onNext={next} onFinish={finish} finishLabel={id ? tr('save') : tr('createAutomation')} busy={editor.saving}>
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
        </Wizard>
      </div>
      {editor.leaveDialog}
    </div>
  );
}
