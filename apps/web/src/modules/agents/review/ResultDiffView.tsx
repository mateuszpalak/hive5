import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { DiffHunk, DiffLine, DiffLineRange, ResultFileDiff } from '@hive/contracts';
import { Badge, cn, Collapse } from '@/ui';
import { FILE_CHANGE_LABELS, fileAnchor, inRange, lineAddress, nextSelection, rangeBetween, splitRows } from './diff-rows';
import { reviewMessages } from './messages';

const { t } = reviewMessages;

export type DiffMode = 'unified' | 'split';
export type SelectVia = 'pointer' | 'keyboard';

/** one line of one side of a file (where line comments are shown) */
export interface DiffLineAt {
  path: string;
  side: 'old' | 'new';
  no: number;
}

export interface ResultDiffViewProps {
  files: readonly ResultFileDiff[];
  mode: DiffMode;
  /**
   * Selected lines (PLQ-431: line comments for the agent). With `onSelectLines` the line numbers
   * become buttons: a click selects a line, Shift+click (or Shift+Enter) extends the range on the
   * same side, dragging over line numbers selects a range, ↑/↓ move between them (with Shift: extend).
   */
  selection?: DiffLineRange | null;
  /** `via`: how the lines were picked (a keyboard pick keeps the focus on the line numbers) */
  onSelectLines?: (range: DiffLineRange | null, via: SelectVia) => void;
  /** content under a line (comment box, comments ending on it) */
  renderAfter?: (at: DiffLineAt) => ReactNode;
  className?: string;
}

const LINE_TONE = {
  add: 'bg-success-soft/70',
  del: 'bg-danger-soft/70',
  context: '',
} as const satisfies Record<DiffLine['kind'], string>;

const SIGN = { add: '+', del: '−', context: ' ' } as const satisfies Record<DiffLine['kind'], string>;
const srSign = (kind: DiffLine['kind']) => (kind === 'add' ? t('diff.added') : kind === 'del' ? t('diff.removed') : '');

interface Picker {
  /** a click or a keyboard choice */
  pick(side: 'old' | 'new', no: number, extend: boolean, via: SelectVia): void;
  /** the pointer moved over another line number while dragging */
  hover(side: 'old' | 'new', no: number): void;
  start(side: 'old' | 'new', no: number): void;
}

/** Unified or side-by-side diff of a result version, one collapsible section per file. */
export function ResultDiffView({ files, mode, selection, onSelectLines, renderAfter, className }: ResultDiffViewProps) {
  if (!files.length) return <p className={cn('text-sm text-muted', className)}>{t('diff.noFiles')}</p>;
  return (
    <div className={cn('space-y-3', className)} data-testid="result-diff">
      {files.map((file) => (
        <FileSection key={file.path} file={file} mode={mode} selection={selection ?? null} onSelectLines={onSelectLines} renderAfter={renderAfter} />
      ))}
    </div>
  );
}

type OnSelect = (r: DiffLineRange | null, via: SelectVia) => void;

function useLinePicker(path: string, selection: DiffLineRange | null, onSelectLines: OnSelect | undefined): Picker | undefined {
  const drag = useRef<{ side: 'old' | 'new'; from: number } | null>(null);
  const latest = useRef(selection);
  latest.current = selection;
  useEffect(() => {
    const stop = () => {
      drag.current = null;
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, []);
  if (!onSelectLines) return undefined;
  return {
    pick: (side, no, extend, via) => onSelectLines(nextSelection(latest.current, { path, side, no }, extend), via),
    start: (side, no) => {
      drag.current = { side, from: no };
    },
    hover: (side, no) => {
      const d = drag.current;
      if (d && d.side === side && d.from !== no) onSelectLines(rangeBetween(path, side, d.from, no), 'pointer');
    },
  };
}

function FileSection({
  file,
  mode,
  selection,
  onSelectLines,
  renderAfter,
}: {
  file: ResultFileDiff;
  mode: DiffMode;
  selection: DiffLineRange | null;
  onSelectLines?: OnSelect | undefined;
  renderAfter?: ((at: DiffLineAt) => ReactNode) | undefined;
}) {
  const [open, setOpen] = useState(true);
  const bodyId = `${fileAnchor(file.path)}-body`;
  const picker = useLinePicker(file.path, selection, onSelectLines);
  return (
    <section id={fileAnchor(file.path)} className="scroll-mt-4 overflow-hidden rounded-lg border border-border bg-surface" aria-label={file.path}>
      <h4 className="m-0">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex min-h-control-sm w-full items-center gap-2 border-b border-border bg-surface-2 px-3 py-1.5 text-left text-xs pointer-coarse:min-h-control-md"
        >
          <ChevronDown className={cn('size-4 shrink-0 text-subtle transition-transform motion-reduce:transition-none', !open && '-rotate-90')} aria-hidden />
          <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-fg" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
            {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
          </span>
          <Badge>{FILE_CHANGE_LABELS[file.change]}</Badge>
          <span className="shrink-0 tabular-nums">
            <span className="text-success">+{file.additions}</span> <span className="text-danger">−{file.deletions}</span>
          </span>
        </button>
      </h4>
      <Collapse open={open}>
        <div id={bodyId}>
          {file.binary ? (
            <p className="px-3 py-2 text-xs text-muted">{t('diff.binary')}</p>
          ) : file.tooLarge ? (
            <p className="px-3 py-2 text-xs text-muted">{t('diff.tooLarge')}</p>
          ) : file.hunks.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted">{t('diff.noContent')}</p>
          ) : (
            <div className="overflow-x-auto font-mono text-xs leading-5 scrollbar-thin" data-diff-file={file.path}>
              {file.hunks.map((hunk) => (
                <Hunk key={hunk.header} path={file.path} hunk={hunk} mode={mode} selection={selection} picker={picker} renderAfter={renderAfter} />
              ))}
            </div>
          )}
        </div>
      </Collapse>
    </section>
  );
}

function After({ path, at, renderAfter }: { path: string; at: { side: 'old' | 'new'; no: number | null }[]; renderAfter?: ((at: DiffLineAt) => ReactNode) | undefined }) {
  if (!renderAfter) return null;
  const parts = at.flatMap((a) => (a.no === null ? [] : [renderAfter({ path, side: a.side, no: a.no })])).filter(Boolean);
  if (!parts.length) return null;
  return (
    <div role="row" className="border-y border-border bg-surface-2/50 font-sans">
      <div role="cell" className="sticky left-0 w-[min(44rem,calc(100vw-3rem))] space-y-2 px-3 py-2 text-sm">
        {parts}
      </div>
    </div>
  );
}

function Hunk({
  path,
  hunk,
  mode,
  selection,
  picker,
  renderAfter,
}: {
  path: string;
  hunk: DiffHunk;
  mode: DiffMode;
  selection: DiffLineRange | null;
  picker: Picker | undefined;
  renderAfter?: ((at: DiffLineAt) => ReactNode) | undefined;
}) {
  return (
    <div role="table" aria-label={t('diff.hunk', { header: hunk.header })} className="min-w-max">
      <div role="row" className="bg-surface-2/60 px-3 py-0.5 text-subtle select-none">
        <span role="cell">{hunk.header}</span>
      </div>
      {mode === 'unified'
        ? hunk.lines.map((line, i) => (
            <div key={i}>
              <UnifiedRow path={path} line={line} selection={selection} picker={picker} />
              <After
                path={path}
                renderAfter={renderAfter}
                at={
                  line.kind === 'context'
                    ? [
                        { side: 'old', no: line.oldNo },
                        { side: 'new', no: line.newNo },
                      ]
                    : line.kind === 'del'
                      ? [{ side: 'old', no: line.oldNo }]
                      : [{ side: 'new', no: line.newNo }]
                }
              />
            </div>
          ))
        : splitRows(hunk.lines).map((row, i) => (
            <div key={i}>
              <div role="row" className="grid grid-cols-2">
                <SplitCell path={path} line={row.left} side="old" selection={selection} picker={picker} />
                <SplitCell path={path} line={row.right} side="new" selection={selection} picker={picker} />
              </div>
              <After
                path={path}
                renderAfter={renderAfter}
                at={[
                  { side: 'old', no: row.left?.oldNo ?? null },
                  { side: 'new', no: row.right?.newNo ?? null },
                ]}
              />
            </div>
          ))}
    </div>
  );
}

/** ↑/↓ between the line numbers of one side of a file; with Shift the selection follows */
function moveFocus(e: KeyboardEvent<HTMLButtonElement>, side: 'old' | 'new', picker: Picker): void {
  const scope = e.currentTarget.closest('[data-diff-file]');
  if (!scope) return;
  const buttons = [...scope.querySelectorAll<HTMLButtonElement>(`button[data-line-side="${side}"]`)];
  const next = buttons[buttons.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
  if (e.shiftKey) picker.pick(side, Number(next.dataset['lineNo']), true, 'keyboard');
}

function LineNo({ no, side, label, picker }: { no: number | null; side: 'old' | 'new'; label: string; picker: Picker | undefined }) {
  const base = 'inline-block w-10 shrink-0 pr-2 text-right text-subtle tabular-nums select-none';
  if (no === null) return <span className={base} aria-hidden />;
  if (!picker) return <span className={base}>{no}</span>;
  return (
    <button
      type="button"
      data-line-side={side}
      data-line-no={no}
      className={cn(base, 'cursor-pointer touch-none rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-accent')}
      aria-label={`${label} ${no}`}
      onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.releasePointerCapture?.(e.pointerId);
        picker.pick(side, no, e.shiftKey, 'pointer');
        if (!e.shiftKey) picker.start(side, no);
      }}
      onPointerEnter={() => picker.hover(side, no)}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        // pointer clicks were handled on pointerdown; this is Enter / Space (detail 0)
        if (e.detail === 0) picker.pick(side, no, e.shiftKey, 'keyboard');
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moveFocus(e, side, picker);
      }}
    >
      {no}
    </button>
  );
}

function UnifiedRow({ path, line, selection, picker }: { path: string; line: DiffLine; selection: DiffLineRange | null; picker: Picker | undefined }) {
  const at = lineAddress(line);
  const selected = at ? inRange(selection, path, at.side, at.no) : false;
  return (
    <div role="row" aria-selected={selection ? selected : undefined} className={cn('flex pr-3', LINE_TONE[line.kind], selected && 'bg-accent-soft ring-1 ring-accent/40 ring-inset')}>
      <span role="cell" className="flex">
        <LineNo no={line.oldNo} side="old" label={t('diff.pickOld')} picker={line.kind === 'context' ? undefined : picker} />
        <LineNo no={line.newNo} side="new" label={t('diff.pick')} picker={picker} />
      </span>
      <span role="cell" className="whitespace-pre">
        <span className={cn('mr-2 inline-block w-3 select-none', line.kind === 'add' && 'text-success', line.kind === 'del' && 'text-danger')} aria-hidden>
          {SIGN[line.kind]}
        </span>
        <span className="sr-only">{srSign(line.kind)}</span>
        {line.text || ' '}
      </span>
    </div>
  );
}

function SplitCell({ path, line, side, selection, picker }: { path: string; line: DiffLine | null; side: 'old' | 'new'; selection: DiffLineRange | null; picker: Picker | undefined }) {
  if (!line) return <span role="cell" className="border-l border-border/60 bg-surface-2/40 first:border-l-0" />;
  const no = side === 'old' ? line.oldNo : line.newNo;
  const selected = no !== null && inRange(selection, path, side, no);
  // a context line is commented on its new side (as in the unified view)
  const pickable = side === 'new' || line.kind !== 'context' ? picker : undefined;
  return (
    <span role="cell" className={cn('flex border-l border-border/60 pr-3 first:border-l-0', LINE_TONE[line.kind], selected && 'bg-accent-soft ring-1 ring-accent/40 ring-inset')}>
      <LineNo no={no} side={side} label={side === 'old' ? t('diff.pickOld') : t('diff.pick')} picker={pickable} />
      <span className="whitespace-pre">
        <span className="sr-only">{srSign(line.kind)}</span>
        {line.text || ' '}
      </span>
    </span>
  );
}
