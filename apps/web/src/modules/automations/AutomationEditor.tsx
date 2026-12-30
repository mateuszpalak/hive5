import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { EmptyState, Spinner } from '@/ui';
import { optionalErrorMessage } from '@hive/contracts';
import { useAutomation } from './api';
import { AutomationForm } from './editor/AutomationForm';
import { SetupWizard } from './editor/SetupWizard';
import { needsSetup } from './editor/steps';
import { draftFromAutomation } from './logic';
import { automationsMessages } from './messages';

const { t } = automationsMessages;

export function AutomationEditorPage() {
  const { automationId } = useParams({ strict: false }) as { automationId: string };
  return <EditExisting id={automationId} />;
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
  return setup ? <SetupWizard key={id} start={start} id={id} missing={automation.data.configMissing ?? []} /> : <AutomationForm key={id} start={start} id={id} />;
}
