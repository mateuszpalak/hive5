import { useState } from 'react';
import { useSession } from '@/shell';
import { ConfirmDialog, WizardDialog } from '@/ui';
import { TEMPLATES, emptyDraft, type TemplateId } from '../logic';
import { automationsMessages } from '../messages';
import { useAutomationWizard } from './use-automation-wizard';
import { useDraft } from './use-draft';
import { wizardMessages } from './wizard.messages';

const { t } = wizardMessages;

function useStartingDraft(template: TemplateId | null) {
  const { user, project } = useSession();
  const [start] = useState(() => {
    const base = { ...emptyDraft(user.id), projectId: project?.id ?? '' };
    return template ? TEMPLATES[template].apply(base) : base;
  });
  return start;
}

export function NewAutomationDialog({ template, onClose }: { template: TemplateId | null; onClose: () => void }) {
  const editor = useDraft(useStartingDraft(template), undefined, onClose);
  const wizard = useAutomationWizard(editor);
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (editor.saving) return;
    if (editor.dirty) setClosing(true);
    else onClose();
  };
  return (
    <>
      <WizardDialog open onClose={close} title={automationsMessages.t('newAutomation')} {...wizard} />
      <ConfirmDialog open={closing} onClose={() => setClosing(false)} onConfirm={onClose} danger title={t('close.title')} description={t('close.description')} confirmLabel={t('close.confirm')} />
      {editor.leaveDialog}
    </>
  );
}
