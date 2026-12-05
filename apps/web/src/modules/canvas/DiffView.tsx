import { useMemo } from 'react';
import { cn } from '@/ui';
import { collapseRows, diffCounts, lineDiff } from './merge';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

/** Line diff of two texts; unchanged stretches are collapsed. */
export function DiffView({ before, after, className, emptyLabel = t('diff.none') }: { before: string; after: string; className?: string; emptyLabel?: string }) {
  const rows = useMemo(() => lineDiff(before, after), [before, after]);
  const counts = diffCounts(rows);
  const shown = useMemo(() => collapseRows(rows), [rows]);
  if (counts.added === 0 && counts.removed === 0) return <p className={cn('text-sm text-muted', className)}>{emptyLabel}</p>;
  return (
    // docs/DESIGN.md: flat chrome, the lines in the faint well; the insert / delete colours are content
    <div className={cn('space-y-1.5', className)}>
      <p className="text-xs text-muted tabular-nums">
        <span className="text-success">+{counts.added}</span> <span className="text-danger">−{counts.removed}</span> {t('diff.lines', { count: counts.added + counts.removed })}
      </p>
      <pre className="max-h-[50vh] overflow-auto rounded-xl bg-fill py-2 font-mono text-xs leading-5 scrollbar-thin" aria-label={t('diff.label')}>
        {shown.map((r, i) =>
          r.kind === 'gap' ? (
            <div key={i} className="my-1 border-y border-border-faint px-3 text-subtle select-none">
              {t('diff.unchanged', { count: r.count })}
            </div>
          ) : (
            <div
              key={i}
              className={cn('px-3 whitespace-pre-wrap', r.kind === 'add' && 'bg-success-soft text-success', r.kind === 'del' && 'bg-danger-soft text-danger line-through decoration-danger/40')}
            >
              <span className="mr-2 inline-block w-3 select-none" aria-hidden>
                {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}
              </span>
              <span className="sr-only">{r.kind === 'add' ? t('diff.added') : r.kind === 'del' ? t('diff.removed') : ''}</span>
              {r.text || ' '}
            </div>
          ),
        )}
      </pre>
    </div>
  );
}
