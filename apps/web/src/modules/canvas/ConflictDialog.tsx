import type { CanvasDocument } from '@hive/contracts';
import { Button, Dialog } from '@/ui';
import { useActorName } from './api';
import { DiffView } from './DiffView';
import { timeAgo } from './format';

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
      title="Dokument zmienił się w trakcie Twojej edycji"
      description={`${who === 'Ty' ? 'Nowszą wersję zapisano w innym oknie' : `Ktoś zapisał nowszą wersję (autor: ${who})`} — wersja ${current.revision}, ${timeAgo(current.updatedAt)}. Wybierz, co zrobić ze swoimi zmianami.`}
      footer={
        <>
          <Button variant="ghost" onClick={() => onChoose('theirs')} disabled={saving}>
            Weź ich wersję
          </Button>
          <Button variant="outline" onClick={() => onChoose('merge')} disabled={saving}>
            Połącz ręcznie
          </Button>
          <Button variant="primary" onClick={() => onChoose('mine')} loading={saving}>
            Zachowaj moją
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-muted">Różnice między Twoją wersją a zapisaną (na zielono to, co jest tylko w zapisanej wersji):</p>
        {mine.title !== current.title && (
          <p className="text-sm">
            Tytuł: <span className="text-danger line-through">{mine.title || '(bez tytułu)'}</span> → <span className="text-success">{current.title || '(bez tytułu)'}</span>
          </p>
        )}
        <DiffView before={mine.body} after={current.body} emptyLabel="Treść jest taka sama — możesz bezpiecznie zachować swoją wersję." />
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
          <li>
            <strong className="text-fg">Zachowaj moją</strong> — zapisze Twoją treść jako nową wersję (zmiany z wersji {current.revision} zostaną w historii).
          </li>
          <li>
            <strong className="text-fg">Weź ich wersję</strong> — porzuci Twoje zmiany i pokaże zapisany dokument.
          </li>
          <li>
            <strong className="text-fg">Połącz ręcznie</strong> — połączy obie wersje w edytorze; sporne fragmenty oznaczymy znacznikami do rozstrzygnięcia.
          </li>
        </ul>
      </div>
    </Dialog>
  );
}
