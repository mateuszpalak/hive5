import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { useSession } from '@/shell';
import { EmptyState, Spinner } from '@/ui';
import { optionalErrorMessage } from '@hive/contracts';
import { useAutomation } from './api';
import { AutomationForm } from './editor/AutomationForm';
import { AutomationWizard } from './editor/AutomationWizard';
import { needsSetup } from './editor/steps';
import { TEMPLATES, draftFromAutomation, emptyDraft, type TemplateId } from './logic';
import { automationsMessages } from './messages';

const { t } = automationsMessages;

export function AutomationEditorPage() {
  const { automationId } = useParams({ strict: false }) as { automationId?: string };
  return automationId ? <EditExisting id={automationId} /> : <CreateNew />;
}

function CreateNew() {
  const { user, project } = useSession();
  const template = new URLSearchParams(window.location.search).get('template');
  const base = { ...emptyDraft(user.id), projectId: project?.id ?? '' };
  const known = template !== null && Object.hasOwn(TEMPLATES, template) ? (template as TemplateId) : null;
  return <AutomationWizard key={known ?? 'blank'} start={known ? TEMPLATES[known].apply(base) : base} />;
}

function EditExisting({ id }: { id: string }) {
  const automation = useAutomation(id);
  const [openedForSetup, setOpenedForSetup] = useState<boolean | null>(null);
  if (automation.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!automation.data) return <EmptyState className="h-full" title={t('automationNotFound')} description={optionalErrorMessage(automation.error)} />;
  const setup = openedForSetup ?? needsSetup(automation.data);
  if (openedForSetup === null) setOpenedForSetup(setup);
  const start = draftFromAutomation(automation.data);
  return setup ? <AutomationWizard key={id} start={start} id={id} missing={automation.data.configMissing ?? []} /> : <AutomationForm key={id} start={start} id={id} />;
}
