import type { DiffLine, DiffLineRange, ResultFileChangeKind } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { reviewMessages } from './messages';

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export function splitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ left: dels[i] ?? null, right: adds[i] ?? null });
    dels = [];
    adds = [];
  };
  for (const line of lines) {
    if (line.kind === 'del') {
      if (adds.length) flush();
      dels.push(line);
    } else if (line.kind === 'add') {
      adds.push(line);
    } else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}

export function lineAddress(line: DiffLine): { side: 'old' | 'new'; no: number } | null {
  if (line.kind === 'del') return line.oldNo === null ? null : { side: 'old', no: line.oldNo };
  return line.newNo === null ? null : { side: 'new', no: line.newNo };
}

export function inRange(range: DiffLineRange | null | undefined, path: string, side: 'old' | 'new', no: number): boolean {
  return Boolean(range && range.path === path && range.side === side && no >= range.start && no <= range.end);
}

export function nextSelection(current: DiffLineRange | null | undefined, point: { path: string; side: 'old' | 'new'; no: number }, extend: boolean): DiffLineRange | null {
  if (extend && current && current.path === point.path && current.side === point.side) {
    return { ...current, start: Math.min(current.start, point.no), end: Math.max(current.end, point.no) };
  }
  if (current && current.path === point.path && current.side === point.side && current.start === point.no && current.end === point.no) return null;
  return { path: point.path, side: point.side, start: point.no, end: point.no };
}

export function rangeBetween(path: string, side: 'old' | 'new', a: number, b: number): DiffLineRange {
  return { path, side, start: Math.min(a, b), end: Math.max(a, b) };
}

export const FILE_CHANGE_LABELS: Readonly<Record<ResultFileChangeKind, string>> = lazyRecord(['added', 'modified', 'deleted', 'renamed'], (c) => reviewMessages.t(`change.${c}`));

export function filesLabel(n: number): string {
  return reviewMessages.t('files', { count: n });
}

export function fileAnchor(path: string): string {
  let hash = 0;
  for (let i = 0; i < path.length; i++) hash = (hash * 31 + path.charCodeAt(i)) | 0;
  return `diff-file-${(hash >>> 0).toString(36)}`;
}
