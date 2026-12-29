import type { ReactNode } from 'react';
import { useSession } from '@/shell';
import { Button } from '@/ui';
import { AuthorityNote, useNameLookup } from '../detail/DefinitionPanel';
import { describeAction, type Draft } from '../logic';
import type { AutomationOptions } from '../types';
import { NeedsTaskWarning } from '../NeedsTaskWarning';
import { TriggerProblems } from '../TriggerProblems';
import { AdvancedFold } from './AdvancedFold';
import { EnabledField, NameField, RunsForFields } from './BasicsFields';
import { FieldErrorText, type UpdateDraft } from './parts';
import { conditionSummary, errorsOf, triggerText, type DraftErrors, type StepId } from './steps';
import { wizardMessages } from './wizard.messages';

const { t } = wizardMessages;

function SummaryRow({ label, step, problems, onStep, children }: { label: string; step: Exclude<StepId, 'check'>; problems: string[]; onStep: (step: StepId) => void; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 px-3.5 py-3 not-last:border-b not-last:border-line">
      <div className="min-w-0 flex-1 space-y-1">
        <dt className="text-small text-muted">{label}</dt>
        <dd className="space-y-1 text-sm break-words">
          {children}
          {problems.map((text) => (
            <FieldErrorText key={text} text={text} />
          ))}
        </dd>
      </div>
      <Button size="sm" variant="ghost" aria-label={t('changeStep', { step: t(`step.${step}`) })} onClick={() => onStep(step)}>
        {t('change')}
      </Button>
    </div>
  );
}

function Summary({
  draft,
  setDraft,
  options,
  errors,
  onStep,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  options: AutomationOptions | undefined;
  errors: DraftErrors;
  onStep: (step: StepId) => void;
}) {
  const lookup = useNameLookup();
  const condition = conditionSummary(draft);
  const trigger = triggerText(draft, options);
  const kind = draft.triggerKind;
  return (
    <dl aria-label={t('summary')} className="rounded-lg border border-line-strong">
      <SummaryRow label={t('summary.when')} step="when" problems={errorsOf('when', errors)} onStep={onStep}>
        <p>{kind === 'schedule' && draft.schedule.preset !== 'interval' ? t('summary.whenWithZone', { trigger, zone: draft.schedule.timezone }) : trigger}</p>
        {condition && (
          <p className="text-muted">
            {t('summary.condition')}: <span className="font-mono text-xs">{condition}</span>
          </p>
        )}
        {(kind === 'webhook' || kind === 'poll') && <TriggerProblems source={draft.webhook.source} event={draft.webhook.event} polling={kind === 'poll'} />}
        <AuthorityNote kind={kind} />
      </SummaryRow>
      <SummaryRow label={t('summary.what')} step="what" problems={errorsOf('what', errors)} onStep={onStep}>
        <ol className="space-y-1.5">
          {draft.actions.map((action, i) => (
            <li key={i} className="space-y-1.5">
              <p>
                <span className="mr-2 font-mono text-xs text-muted">{i + 1}</span>
                {describeAction(action, lookup)}
              </p>
              {action.kind === 'run_agent' && action.instruction.trim() && <p className="line-clamp-2 pl-5 text-small text-muted">{action.instruction}</p>}
              <NeedsTaskWarning draft={draft} index={i} workflows={options?.workflows} onFix={setDraft} />
            </li>
          ))}
        </ol>
      </SummaryRow>
    </dl>
  );
}

interface CheckStepProps {
  draft: Draft;
  update: UpdateDraft;
  setDraft: (d: Draft) => void;
  options: AutomationOptions | undefined;
  errors: DraftErrors;
  onName: (name: string) => void;
  nameSuggested: boolean;
  creating: boolean;
  onStep: (step: StepId) => void;
}

export function CheckStep({ draft, update, setDraft, options, errors, onName, nameSuggested, creating, onStep }: CheckStepProps) {
  const { user } = useSession();
  const enabledHint = creating && draft.ownerId === user.id ? t(draft.enabled ? 'onHint' : 'offHint') : undefined;
  return (
    <div className="flex flex-col gap-4">
      <Summary draft={draft} setDraft={setDraft} options={options} errors={errors} onStep={onStep} />
      <NameField value={draft.name} onChange={onName} error={errors['name']} help={nameSuggested ? t('suggestedName') : undefined} />
      <RunsForFields draft={draft} update={update} options={options} />
      <EnabledField draft={draft} update={update} hint={enabledHint} />
      <AdvancedFold draft={draft} update={update} options={options} />
    </div>
  );
}
