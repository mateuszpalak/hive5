import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { automationPageMessages } from '../page.messages';

const { t } = automationPageMessages;

export function EditorHeader({ title, subtitle, onLeave, children }: { title: string; subtitle: string; onLeave: () => void; children: ReactNode }) {
  return (
    <div data-page-header className="flex items-start gap-2">
      <button
        type="button"
        onClick={onLeave}
        aria-label={t('cancel')}
        className="-ml-1.5 grid size-control-md shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-selected hover:text-ink md:hidden [&>svg]:size-4"
      >
        <ArrowLeft />
      </button>
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-lg sm:text-xl">{title}</h1>
        <p className="truncate text-sm text-muted">{subtitle}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
