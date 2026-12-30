import { useState } from 'react';
import { ListChecks } from 'lucide-react';
import { useSession } from '@/shell';
import { Button, ListSection } from '@/ui';
import { safetyMessages } from './messages';
import { SafetyWizard } from './SafetyWizard';

export function SafetyWizardEntry() {
  const { hasRole } = useSession();
  const { t } = safetyMessages.useT();
  const [open, setOpen] = useState(false);
  if (!hasRole('admin')) return null;
  return (
    <>
      <ListSection title={t('entry.title')} description={t('entry.description')}>
        <div>
          <Button variant="secondary" icon={<ListChecks className="size-4" />} onClick={() => setOpen(true)}>
            {t('entry.open')}
          </Button>
        </div>
      </ListSection>
      {open && <SafetyWizard onClose={() => setOpen(false)} />}
    </>
  );
}
