import { useBreadcrumbTail } from '@/shell';
import { Badge, Button, Wizard } from '@/ui';
import type { Draft } from '../logic';
import { automationsMessages } from '../messages';
import { automationPageMessages } from '../page.messages';
import { EditorHeader } from './EditorHeader';
import { useAutomationWizard } from './use-automation-wizard';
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

export function SetupWizard({ start, id, missing }: { start: Draft; id: string; missing: readonly string[] }) {
  const editor = useDraft(start, id);
  const wizard = useAutomationWizard(editor, id);
  const { baseline, leave } = editor;
  useBreadcrumbTail({ label: baseline.name, to: '/automations/$automationId', params: { automationId: id } }, t('setUp'));
  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-4 py-4 sm:px-6 sm:py-6 sm:pb-12">
        <EditorHeader title={t('setUp')} subtitle={baseline.name || tr('triggerActions')} onLeave={leave}>
          <Button variant="ghost" className="max-md:hidden" onClick={leave}>
            {automationPageMessages.t('cancel')}
          </Button>
        </EditorHeader>
        <LeftEmpty fields={missing} />
        <Wizard {...wizard} />
      </div>
      {editor.leaveDialog}
    </div>
  );
}
