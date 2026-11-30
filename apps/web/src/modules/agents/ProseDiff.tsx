import { useMemo, useState } from 'react';
import { diffLines, diffWordsWithSpace, type Change } from 'diff';
import { cn } from '@/ui';
import { profileMessages } from './profile.messages';

const { t } = profileMessages;

/**
 * Readable diff of two prose texts (agent instructions). "Words" marks changed words inline in
 * the running text; "Lines" lists changed lines. Long unchanged stretches fold into "⋯ N unchanged
 * lines" (click to show).
 */

export interface DiffStats {
  added: number;
  removed: number;
}

const words = (s: string) => (s.match(/\S+/g) ?? []).length;

/**
 * Lines first, then words inside a changed line: a new rule reads as one green line, and only a
 * reworded line gets the word-by-word marks.
 */
export function proseChanges(before: string, after: string): Change[] {
  const lines = diffLines(before, after);
  const out: Change[] = [];
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i]!;
    const next = lines[i + 1];
    if (c.removed && next?.added) {
      out.push(...diffWordsWithSpace(c.value, next.value));
      i++;
    } else out.push(c);
  }
  return out;
}

export function proseDiffStats(before: string, after: string): DiffStats {
  let added = 0;
  let removed = 0;
  for (const c of proseChanges(before, after)) {
    if (c.added) added += words(c.value);
    else if (c.removed) removed += words(c.value);
  }
  return { added, removed };
}

/** unchanged text longer than this many lines is folded (keeping 2 lines of context on each side) */
const FOLD_LINES = 6;
const CONTEXT = 2;

type Piece = { kind: 'same' | 'add' | 'del'; text: string } | { kind: 'fold'; hidden: string; lines: number; head: string; tail: string };

export function foldUnchanged(changes: Change[]): Piece[] {
  return changes.map((c, i): Piece => {
    if (c.added) return { kind: 'add', text: c.value };
    if (c.removed) return { kind: 'del', text: c.value };
    const lines = c.value.split('\n');
    if (lines.length <= FOLD_LINES + 1) return { kind: 'same', text: c.value };
    const first = i === 0;
    const last = i === changes.length - 1;
    const headN = first ? 0 : CONTEXT;
    const tailN = last ? 0 : CONTEXT;
    const hiddenLines = lines.length - headN - tailN;
    if (hiddenLines < 3) return { kind: 'same', text: c.value };
    // context lines keep their line break so the text around the fold reads naturally
    const head = headN ? lines.slice(0, headN).join('\n') + '\n' : '';
    const tail = tailN ? '\n' + lines.slice(lines.length - tailN).join('\n') : '';
    const hidden = lines.slice(headN, lines.length - tailN).join('\n');
    return { kind: 'fold', hidden, lines: hiddenLines, head, tail };
  });
}

function Fold({ piece }: { piece: Extract<Piece, { kind: 'fold' }> }) {
  const [open, setOpen] = useState(false);
  if (open) return <span>{piece.head + piece.hidden + piece.tail}</span>;
  return (
    <>
      {piece.head}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="my-1 block w-full rounded-md bg-surface-2 px-2 py-1 text-left font-sans text-xs text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
      >
        {t('diff.unchanged', { count: piece.lines })}
      </button>
      {piece.tail.replace(/^\n/, '')}
    </>
  );
}

/** a changed stretch; its trailing line breaks stay outside the highlight */
function Mark({ kind, text }: { kind: 'add' | 'del'; text: string }) {
  const core = text.replace(/\n+$/, '');
  const breaks = text.slice(core.length);
  const Tag = kind === 'add' ? 'ins' : 'del';
  return (
    <>
      <Tag className={cn('rounded-sm px-0.5', kind === 'add' ? 'bg-success-soft text-success no-underline' : 'bg-danger-soft text-danger decoration-danger/60')}>
        <span className="sr-only">{kind === 'add' ? t('diff.added') : t('diff.removed')}</span>
        {core}
        <span className="sr-only">]</span>
      </Tag>
      {breaks}
    </>
  );
}

export function ProseDiff({ before, after, className }: { before: string; after: string; className?: string }) {
  const [mode, setMode] = useState<'words' | 'lines'>('words');
  const changes = useMemo(() => (mode === 'words' ? proseChanges(before, after) : diffLines(before, after)), [before, after, mode]);
  const pieces = useMemo(() => foldUnchanged(changes), [changes]);
  const stats = useMemo(() => proseDiffStats(before, after), [before, after]);
  const unchanged = stats.added === 0 && stats.removed === 0;

  return (
    <div className={cn('overflow-hidden rounded-lg border border-border bg-surface', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface-2/70 px-3 py-1.5 text-xs">
        <span className="text-muted tabular-nums">
          <span className="font-medium text-success">+{stats.added}</span> <span className="font-medium text-danger">−{stats.removed}</span> {t('diff.words', { count: stats.added + stats.removed })}
        </span>
        <div role="radiogroup" aria-label={t('diff.view')} className="ml-auto inline-flex rounded-md border border-border bg-surface p-0.5">
          {(['words', 'lines'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                'h-control-sm rounded px-2.5 font-medium transition-colors pointer-coarse:h-control-md',
                mode === m ? 'bg-accent-soft text-fg dark:bg-accent/20' : 'text-muted hover:text-fg',
              )}
            >
              {m === 'words' ? t('diff.modeWords') : t('diff.modeLines')}
            </button>
          ))}
        </div>
      </div>
      {unchanged ? (
        <p className="px-3 py-2 text-sm text-muted">{t('diff.none')}</p>
      ) : mode === 'words' ? (
        <div className="max-h-[50vh] overflow-auto px-3 py-2 text-sm leading-6 break-words whitespace-pre-wrap scrollbar-thin" aria-label={t('diff.label')}>
          {pieces.map((p, i) => (p.kind === 'fold' ? <Fold key={i} piece={p} /> : p.kind === 'add' || p.kind === 'del' ? <Mark key={i} kind={p.kind} text={p.text} /> : <span key={i}>{p.text}</span>))}
        </div>
      ) : (
        <div className="max-h-[50vh] overflow-auto py-1 text-sm leading-6 scrollbar-thin" aria-label={t('diff.labelLines')}>
          {pieces.flatMap((p, i) => {
            if (p.kind === 'fold')
              return [
                <div key={i} className="px-3">
                  <Fold piece={p} />
                </div>,
              ];
            const lines = p.text.replace(/\n$/, '').split('\n');
            return lines.map((line, j) => (
              <div
                key={`${i}:${j}`}
                className={cn(
                  'flex gap-2 px-3 whitespace-pre-wrap break-words',
                  p.kind === 'add' && 'bg-success-soft text-success',
                  p.kind === 'del' && 'bg-danger-soft text-danger line-through decoration-danger/50',
                )}
              >
                <span className="w-3 shrink-0 select-none" aria-hidden>
                  {p.kind === 'add' ? '+' : p.kind === 'del' ? '−' : ''}
                </span>
                <span className="sr-only">{p.kind === 'add' ? t('diff.addedShort') : p.kind === 'del' ? t('diff.removedShort') : ''}</span>
                <span className="min-w-0">{line || ' '}</span>
              </div>
            ));
          })}
        </div>
      )}
    </div>
  );
}
