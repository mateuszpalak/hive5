import { Badge, Button, Dialog, ListGroup, ListRow } from '@/ui';
import { formatDateTime } from '../meta';
import { workflowsMessages } from '../messages';
import type { WorkflowDetail } from '../types';
import { editorMenuMessages } from './editor-menu.messages';

const { t: tr } = workflowsMessages;
const { t } = editorMenuMessages;

export function VersionsDialog({ open, onClose, detail, onRestore }: { open: boolean; onClose: () => void; detail: WorkflowDetail; onRestore: (version: number) => void }) {
  const restore = (version: number) => {
    onClose();
    onRestore(version);
  };
  return (
    <Dialog open={open} onClose={onClose} title={tr('versions')} description={t('hint')}>
      <ListGroup>
        {detail.versions.map((v) => (
          <ListRow
            key={v.version}
            title={`v${v.version}${v.note ? `: ${v.note}` : ''}`}
            description={formatDateTime(v.createdAt)}
            {...(v.version === detail.workflow.version ? { titleExtra: <Badge>{t('current')}</Badge> } : {})}
            actionsVisible
            actions={
              <Button size="sm" onClick={() => restore(v.version)} aria-label={t('restoreLabel', { version: v.version })}>
                {t('restore')}
              </Button>
            }
          />
        ))}
      </ListGroup>
    </Dialog>
  );
}
