import { FolderX } from 'lucide-react';
import { runMessages } from '../run.messages';

const { t } = runMessages;

export function NoRepositoryNote({ show }: { show: boolean | undefined }) {
  if (!show) return null;
  return (
    <span className="flex w-fit max-w-full items-start gap-1 text-xs text-muted" data-testid="run-no-repository">
      <FolderX className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>{t('page.noRepository')}</span>
    </span>
  );
}
