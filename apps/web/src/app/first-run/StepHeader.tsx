import { createContext, useContext, useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/ui';
import { firstRunMessages } from './messages';

export const StepBusyContext = createContext<(busy: boolean) => void>(() => {});

export function StepHeader({ title, onBack, disabled, quiet = false }: { title: string; onBack?: (() => void) | undefined; disabled?: boolean; quiet?: boolean }) {
  const { t } = firstRunMessages.useT();
  const reportBusy = useContext(StepBusyContext);
  useEffect(() => {
    reportBusy(Boolean(disabled));
    return () => reportBusy(false);
  }, [disabled, reportBusy]);
  if (quiet && !onBack) return <h2 className="sr-only">{title}</h2>;
  return (
    <div className="flex items-center gap-2">
      {onBack && (
        <Button variant="ghost" size="icon" aria-label={t('back')} onClick={onBack} disabled={disabled} className="-ml-1.5">
          <ArrowLeft className="size-4" />
        </Button>
      )}
      <h2 className="text-base font-semibold">{title}</h2>
    </div>
  );
}
