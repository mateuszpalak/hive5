import { Link } from '@tanstack/react-router';
import { ArrowLeft, Save } from 'lucide-react';
import { Button, shortcutTooltip } from '@/ui';
import { useScopeLabel } from './components';
import type { ScopeInput } from './types';
import { knowledgeMessages } from './messages';
import { docMessages } from './doc.messages';

const { t } = knowledgeMessages;
const { t: td } = docMessages;

export function DocEditorBar({
  scope,
  editing,
  saving,
  canSave,
  onCancel,
  onSave,
}: {
  scope: ScopeInput;
  editing: boolean;
  saving: boolean;
  canSave: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  const scopeLabel = useScopeLabel();
  const scopeSearch = scope.kind === 'project' ? { scope: 'project', projectId: scope.projectId } : { scope: scope.kind };
  const saveLabel = editing ? t('save') : t('createDocument');
  return (
    <div data-form-header className="flex min-h-topbar shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line py-1.5 pr-2 pl-2 sm:pr-4 sm:pl-3">
      <Button variant="ghost" size="icon-sm" aria-label={t('back')} title={t('back')} onClick={onCancel}>
        <ArrowLeft className="size-4" />
      </Button>
      <nav aria-label={td('breadcrumb')} className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <Link to="/knowledge" className="shrink-0 text-muted hover:text-ink max-sm:hidden">
          {t('knowledge')}
        </Link>
        <span className="text-subtle max-sm:hidden" aria-hidden>
          /
        </span>
        <Link to="/knowledge" search={scopeSearch as never} className="max-w-40 shrink-0 truncate text-muted hover:text-ink max-sm:hidden">
          {scopeLabel(scope as never)}
        </Link>
        <span className="text-subtle max-sm:hidden" aria-hidden>
          /
        </span>
        <h1 aria-current="page" className="min-w-0 truncate text-sm font-normal text-ink">
          {editing ? t('editDocument') : t('newDocument')}
        </h1>
      </nav>
      <Button variant="ghost" className="max-sm:hidden" onClick={onCancel} data-form-cancel>
        {t('cancel')}
      </Button>
      <Button variant="primary" icon={<Save className="size-4" />} loading={saving} disabled={!canSave} onClick={onSave} title={shortcutTooltip(saveLabel, 'mod+s')} data-form-primary>
        {saveLabel}
      </Button>
    </div>
  );
}
