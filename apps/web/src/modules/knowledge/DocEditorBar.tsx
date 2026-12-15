import { Save } from 'lucide-react';
import { PageBar, useBreadcrumbTail } from '@/shell';
import { Button, shortcutTooltip } from '@/ui';
import { useScopeLabel } from './components';
import type { ScopeInput } from './types';
import { knowledgeMessages } from './messages';

const { t } = knowledgeMessages;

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
  const title = editing ? t('editDocument') : t('newDocument');
  useBreadcrumbTail({ label: scopeLabel(scope as never), to: '/knowledge', search: scopeSearch }, title);
  return (
    <PageBar
      title={title}
      back={{ onClick: onCancel, label: t('back') }}
      actions={
        <>
          <Button variant="ghost" className="max-sm:hidden" onClick={onCancel} data-form-cancel>
            {t('cancel')}
          </Button>
          <Button variant="primary" icon={<Save className="size-4" />} loading={saving} disabled={!canSave} onClick={onSave} title={shortcutTooltip(saveLabel, 'mod+s')} data-form-primary>
            {saveLabel}
          </Button>
        </>
      }
    />
  );
}
