import { cn } from './cn';
import { uiMessages } from './messages';

export function Spinner({ className, label }: { className?: string; label?: string }) {
  return <span role="status" aria-label={label ?? uiMessages.t('loading')} className={cn('inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent', className)} />;
}

export function FullPageSpinner({ label }: { label?: string }) {
  return (
    <div className="grid h-full place-items-center text-muted">
      <div className="flex flex-col items-center gap-3">
        <Spinner className="size-6 text-accent" />
        {label && <p className="text-sm">{label}</p>}
      </div>
    </div>
  );
}
