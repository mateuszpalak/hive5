import type { CanvasDocument, Id } from '@hive/contracts';
import { cn } from '@/ui';
import { useActorName, useRevisions } from './api';
import { formatDateTime, timeAgo } from './format';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

const VISIBLE = 12;

export function HistoryAside({ channelId, canvas, onOpen }: { channelId: Id; canvas: CanvasDocument; onOpen: (revision: number) => void }) {
  const revisions = useRevisions(channelId, canvas.revision > 0);
  const actorName = useActorName();
  const list = (revisions.data ?? []).slice(0, VISIBLE);
  return (
    <aside aria-label={t('history')} className="hidden w-70 shrink-0 overflow-y-auto border-l border-line bg-panel px-4 py-4 scrollbar-thin lg:block">
      <h2 className="mb-2 px-1 text-xs font-medium text-subtle">{t('history')}</h2>
      {list.length > 0 && (
        <ul className="space-y-px">
          {list.map((r) => {
            const current = r.revision === canvas.revision;
            return (
              <li key={r.revision}>
                <button
                  type="button"
                  onClick={() => onOpen(r.revision)}
                  aria-current={current || undefined}
                  className={cn(
                    'w-full rounded-sm px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
                    current ? 'bg-selected' : 'hover:bg-selected',
                  )}
                >
                  <span className="block text-sm font-medium text-ink">
                    {t('history.version', { revision: r.revision })}
                    {current && <span className="font-normal text-muted"> {t('history.currentSuffix')}</span>}
                  </span>
                  <span className="block truncate text-small text-muted" title={formatDateTime(r.createdAt)}>
                    {actorName(r.author)} · {timeAgo(r.createdAt)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 px-1 text-small text-muted">{t('agentsCanEdit')}</p>
    </aside>
  );
}
