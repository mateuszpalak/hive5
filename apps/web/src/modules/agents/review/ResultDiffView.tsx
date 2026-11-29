import { useState, type MouseEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import type { DiffHunk, DiffLine, DiffLineRange, ResultFileDiff } from '@hive/contracts';
import { Badge, cn } from '@/ui';
import { FILE_CHANGE_LABELS, fileAnchor, inRange, lineAddress, nextSelection, splitRows } from './diff-rows';

export type DiffMode = 'unified' | 'split';

export interface ResultDiffViewProps {
  files: readonly ResultFileDiff[];
  mode: DiffMode;
  /**
   * Selected lines (PLQ-431: line comments for the agent). With `onSelectLines` the line numbers
   * become buttons: a click selects a line, Shift+click extends the range on the same side.
   */
  selection?: DiffLineRange | null;
  onSelectLines?: (range: DiffLineRange | null) => void;
  className?: string;
}

const LINE_TONE = {
  add: 'bg-success-soft/70',
  del: 'bg-danger-soft/70',
  context: '',
} as const satisfies Record<DiffLine['kind'], string>;

const SIGN = { add: '+', del: '−', context: ' ' } as const satisfies Record<DiffLine['kind'], string>;
const SR_SIGN = { add: 'dodano: ', del: 'usunięto: ', context: '' } as const satisfies Record<DiffLine['kind'], string>;

/** Unified or side-by-side diff of a result version, one collapsible section per file. */
export function ResultDiffView({ files, mode, selection, onSelectLines, className }: ResultDiffViewProps) {
  if (!files.length) return <p className={cn('text-sm text-muted', className)}>Ta wersja nie zmienia żadnych plików.</p>;
  return (
    <div className={cn('space-y-3', className)} data-testid="result-diff">
      {files.map((file) => (
        <FileSection key={file.path} file={file} mode={mode} selection={selection ?? null} onSelectLines={onSelectLines} />
      ))}
    </div>
  );
}

function FileSection({
  file,
  mode,
  selection,
  onSelectLines,
}: {
  file: ResultFileDiff;
  mode: DiffMode;
  selection: DiffLineRange | null;
  onSelectLines?: ((r: DiffLineRange | null) => void) | undefined;
}) {
  const [open, setOpen] = useState(true);
  const bodyId = `${fileAnchor(file.path)}-body`;
  const select = onSelectLines ? (side: 'old' | 'new', no: number, e: MouseEvent) => onSelectLines(nextSelection(selection, { path: file.path, side, no }, e.shiftKey)) : undefined;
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
      {open && (
        <div id={bodyId}>
          {file.binary ? (
            <p className="px-3 py-2 text-xs text-muted">Plik binarny — podgląd niedostępny.</p>
          ) : file.tooLarge ? (
            <p className="px-3 py-2 text-xs text-muted">Zmiana w tym pliku jest za duża, żeby ją tu pokazać.</p>
          ) : file.hunks.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted">Bez zmian w treści (np. tylko uprawnienia albo nazwa).</p>
          ) : (
            <div className="overflow-x-auto font-mono text-xs leading-5 scrollbar-thin">
              {file.hunks.map((hunk) => (
                <Hunk key={hunk.header} path={file.path} hunk={hunk} mode={mode} selection={selection} select={select} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

type Select = ((side: 'old' | 'new', no: number, e: MouseEvent) => void) | undefined;

function Hunk({ path, hunk, mode, selection, select }: { path: string; hunk: DiffHunk; mode: DiffMode; selection: DiffLineRange | null; select: Select }) {
  return (
    <div role="table" aria-label={`Fragment ${hunk.header}`} className="min-w-max">
      <div role="row" className="bg-surface-2/60 px-3 py-0.5 text-subtle select-none">
        <span role="cell">{hunk.header}</span>
      </div>
      {mode === 'unified'
        ? hunk.lines.map((line, i) => <UnifiedRow key={i} path={path} line={line} selection={selection} select={select} />)
        : splitRows(hunk.lines).map((row, i) => (
            <div key={i} role="row" className="grid grid-cols-2">
              <SplitCell path={path} line={row.left} side="old" selection={selection} select={select} />
              <SplitCell path={path} line={row.right} side="new" selection={selection} select={select} />
            </div>
          ))}
    </div>
  );
}

function LineNo({ no, side, label, select }: { no: number | null; side: 'old' | 'new'; label: string; select: Select }) {
  const base = 'inline-block w-10 shrink-0 pr-2 text-right text-subtle tabular-nums select-none';
  if (no === null) return <span className={base} aria-hidden />;
  if (!select) return <span className={base}>{no}</span>;
  return (
    <button type="button" className={cn(base, 'rounded-sm hover:text-fg focus-visible:outline-2 focus-visible:outline-accent')} aria-label={`${label} ${no}`} onClick={(e) => select(side, no, e)}>
      {no}
    </button>
  );
}

function UnifiedRow({ path, line, selection, select }: { path: string; line: DiffLine; selection: DiffLineRange | null; select: Select }) {
  const at = lineAddress(line);
  const selected = at ? inRange(selection, path, at.side, at.no) : false;
  return (
    <div role="row" aria-selected={selection ? selected : undefined} className={cn('flex pr-3', LINE_TONE[line.kind], selected && 'bg-accent-soft ring-1 ring-inset ring-accent/40')}>
      <span role="cell" className="flex">
        <LineNo no={line.oldNo} side="old" label="Zaznacz starą linię" select={select} />
        <LineNo no={line.newNo} side="new" label="Zaznacz linię" select={select} />
      </span>
      <span role="cell" className="whitespace-pre">
        <span className={cn('mr-2 inline-block w-3 select-none', line.kind === 'add' && 'text-success', line.kind === 'del' && 'text-danger')} aria-hidden>
          {SIGN[line.kind]}
        </span>
        <span className="sr-only">{SR_SIGN[line.kind]}</span>
        {line.text || ' '}
      </span>
    </div>
  );
}

function SplitCell({ path, line, side, selection, select }: { path: string; line: DiffLine | null; side: 'old' | 'new'; selection: DiffLineRange | null; select: Select }) {
  if (!line) return <span role="cell" className="border-l border-border/60 bg-surface-2/40 first:border-l-0" />;
  const no = side === 'old' ? line.oldNo : line.newNo;
  const selected = no !== null && inRange(selection, path, side, no);
  return (
    <span role="cell" className={cn('flex border-l border-border/60 pr-3 first:border-l-0', LINE_TONE[line.kind], selected && 'bg-accent-soft ring-1 ring-inset ring-accent/40')}>
      <LineNo no={no} side={side} label={side === 'old' ? 'Zaznacz starą linię' : 'Zaznacz linię'} select={select} />
      <span className="whitespace-pre">
        <span className="sr-only">{SR_SIGN[line.kind]}</span>
        {line.text || ' '}
      </span>
    </span>
  );
}
