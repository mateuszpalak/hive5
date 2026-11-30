import type { CanvasDocument } from '@hive/contracts';
import { Button, Dialog } from '@/ui';
import { useActorName } from './api';
import { DiffView } from './DiffView';
import { timeAgo } from './format';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

export type ConflictChoice = 'mine' | 'theirs' | 'merge';

/**
 * Save conflict: someone saved a newer revision while you were editing. Choose to keep your
 * version (overwrite), take theirs (drop your edits) or merge both by hand.
 */
export function ConflictDialog({
  open,
  current,
  mine,
  saving,
  onChoose,
  onClose,
}: {
  open: boolean;
  current: CanvasDocument | null;
  mine: { title: string; body: string };
  saving: boolean;
  onChoose: (choice: ConflictChoice) => void;
  onClose: () => void;
}) {
  const actorName = useActorName();
  if (!current) return null;
  const who = actorName(current.updatedBy);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="xl"
      title={t('conflict.title')}
      description={t('conflict.description', {
        who: who === t('actor.you') ? t('conflict.otherWindow') : t('conflict.someone', { who }),
        revision: current.revision,
        ago: timeAgo(current.updatedAt),
      })}
      footer={
        <>
          <Button variant="ghost" onClick={() => onChoose('theirs')} disabled={saving}>
            {t('conflict.theirs')}
          </Button>
          <Button variant="outline" onClick={() => onChoose('merge')} disabled={saving}>
            {t('conflict.merge')}
          </Button>
          <Button variant="primary" onClick={() => onChoose('mine')} loading={saving}>
            {t('conflict.mine')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-muted">{t('conflict.diffIntro')}</p>
        {mine.title !== current.title && (
          <p className="text-sm">
            {t('titleChange')} <span className="text-danger line-through">{mine.title || t('untitled')}</span> → <span className="text-success">{current.title || t('untitled')}</span>
          </p>
        )}
        <DiffView before={mine.body} after={current.body} emptyLabel={t('conflict.same')} />
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
          <li>
            <strong className="text-fg">{t('conflict.mine')}</strong>
            {t('conflict.mineHint', { revision: current.revision })}
          </li>
          <li>
            <strong className="text-fg">{t('conflict.theirs')}</strong>
            {t('conflict.theirsHint')}
          </li>
          <li>
            <strong className="text-fg">{t('conflict.merge')}</strong>
            {t('conflict.mergeHint')}
          </li>
        </ul>
      </div>
    </Dialog>
  );
}
