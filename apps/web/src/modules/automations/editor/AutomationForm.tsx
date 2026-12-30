import { useMemo, useState } from 'react';
import { useBreadcrumbTail } from '@/shell';
import { Button, toast } from '@/ui';
import { AuthorityNote } from '../detail/DefinitionPanel';
import { validateDraft, variablesFor, type Draft } from '../logic';
import { automationsMessages } from '../messages';
import { automationPageMessages } from '../page.messages';
import { ActionsSection } from './ActionsSection';
import { AdvancedFold } from './AdvancedFold';
import { EnabledField, NameField, RunsForFields } from './BasicsFields';
import { EditorHeader } from './EditorHeader';
import { FilterEditor } from './FilterEditor';
import { FieldErrorText } from './parts';
import { TriggerSection } from './TriggerFields';
import { useDraft } from './use-draft';

const { t: tr } = automationsMessages;

const FORM_ID = 'automation-form';

export function AutomationForm({ start, id }: { start: Draft; id: string }) {
  const editor = useDraft(start, id);
  const { baseline, draft, setDraft, update, options, leave, saving, dirty } = editor;
  const [submitted, setSubmitted] = useState(false);
  const errors = useMemo(() => validateDraft(draft), [draft]);
  const shown = submitted ? errors : {};
  useBreadcrumbTail({ label: baseline.name, to: '/automations/$automationId', params: { automationId: id } }, tr('editAutomation'));

  const submit = () => {
    setSubmitted(true);
    if (Object.keys(errors).length > 0) toast.error(tr('fixTheMarkedFields'));
    else void editor.save(draft);
  };
  const actions = (
    <>
      <Button variant="ghost" onClick={leave}>
        {automationPageMessages.t('cancel')}
      </Button>
      <Button type="submit" form={FORM_ID} variant="primary" loading={saving} disabled={!dirty}>
        {tr('save')}
      </Button>
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        id={FORM_ID}
        className="min-h-0 flex-1 overflow-y-auto"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-7 px-4 py-4 sm:px-6 sm:py-6 sm:pb-12 xl:flex-row xl:px-10">
          <div className="flex min-w-0 flex-col gap-3.5 xl:w-[420px] xl:shrink-0">
            <EditorHeader title={tr('editAutomation')} subtitle={draft.name || tr('triggerActions')} onLeave={leave}>
              {actions}
            </EditorHeader>
            {editor.serverError && <FieldErrorText text={editor.serverError} className="text-sm" />}
            <NameField value={draft.name} onChange={(name) => update({ name })} error={shown['name']} />
            <RunsForFields draft={draft} update={update} options={options} />
            <EnabledField draft={draft} update={update} />
            <TriggerSection draft={draft} update={update} options={options} errors={shown} />
            <AuthorityNote kind={draft.triggerKind} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-5 xl:pt-[66px]">
            {draft.triggerKind !== 'schedule' && <FilterEditor draft={draft} update={update} error={shown['filter']} variables={variablesFor(draft, options)} />}
            <ActionsSection draft={draft} update={update} setDraft={setDraft} options={options} errors={shown} />
            <AdvancedFold draft={draft} update={update} options={options} />
            <div className="flex items-center justify-end gap-2 md:hidden">{actions}</div>
          </div>
        </div>
      </form>
      {editor.leaveDialog}
    </div>
  );
}
