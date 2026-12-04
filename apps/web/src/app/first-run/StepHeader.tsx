import { ArrowLeft } from 'lucide-react';
import { Button } from '@/ui';
import { firstRunMessages } from './messages';

/** Back button + title of a wizard step. */
export function StepHeader({ title, onBack, disabled }: { title: string; onBack: () => void; disabled?: boolean }) {
  const { t } = firstRunMessages.useT();
  return (
    <div className="flex items-center gap-2">
      <Button variant="ghost" size="icon" aria-label={t('back')} onClick={onBack} disabled={disabled} className="-ml-2">
        <ArrowLeft className="size-4" />
      </Button>
      <h2 className="font-display text-lg font-bold">{title}</h2>
    </div>
  );
}
