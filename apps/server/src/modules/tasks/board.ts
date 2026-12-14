import { DEFAULT_TASK_COLUMN_COLORS } from '@hive/contracts';
import { renderServerMessage, sm, type ServerLocale, type ServerMessage } from '../../sdk.ts';

export interface ColumnSpec {
  key: string;
  name: string;
  color: string | null;
  isDone: boolean;
}

export const DEFAULT_COLUMNS: readonly ColumnSpec[] = [
  { key: 'backlog', name: 'Backlog', color: DEFAULT_TASK_COLUMN_COLORS.backlog, isDone: false },
  { key: 'todo', name: 'To do', color: DEFAULT_TASK_COLUMN_COLORS.todo, isDone: false },
  { key: 'in_progress', name: 'In progress', color: DEFAULT_TASK_COLUMN_COLORS.in_progress, isDone: false },
  { key: 'in_review', name: 'In review', color: DEFAULT_TASK_COLUMN_COLORS.in_review, isDone: false },
  { key: 'done', name: 'Done', color: DEFAULT_TASK_COLUMN_COLORS.done, isDone: true },
];

const DEFAULT_COLUMN_NAMES: Readonly<Record<string, ServerMessage>> = {
  backlog: sm('seed.column.backlog'),
  todo: sm('seed.column.todo'),
  in_progress: sm('seed.column.inProgress'),
  in_review: sm('seed.column.inReview'),
  done: sm('seed.column.done'),
};

export function defaultColumns(locale: ServerLocale): ColumnSpec[] {
  return DEFAULT_COLUMNS.map((c) => {
    const name = DEFAULT_COLUMN_NAMES[c.key];
    return { ...c, name: name ? renderServerMessage(locale, name) : c.name };
  });
}

export const COLUMN_KEY_RE = /^[a-z0-9][a-z0-9_]{0,39}$/;
export const MAX_COLUMNS = 20;

export function columnKeyFromName(name: string): string {
  const k = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[łŁ]/g, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return COLUMN_KEY_RE.test(k) ? k : `col_${k || 'x'}`.slice(0, 40);
}

export function normalizeColumns(input: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[]): ColumnSpec[] {
  if (input.length === 0) throw new Error('A board must have at least one column');
  if (input.length > MAX_COLUMNS) throw new Error(`At most ${MAX_COLUMNS} columns`);
  const used = new Set<string>();
  const out: ColumnSpec[] = [];
  for (const col of input) {
    const name = col.name.trim();
    if (!name) throw new Error('The column name cannot be empty');
    let key = col.key?.trim() || columnKeyFromName(name);
    if (!COLUMN_KEY_RE.test(key)) throw new Error(`Invalid column key: ${key}`);
    if (used.has(key)) {
      if (col.key) throw new Error(`Duplicate column key: ${key}`);
      let i = 2;
      while (used.has(`${key}_${i}`)) i++;
      key = `${key}_${i}`.slice(0, 40);
    }
    used.add(key);
    out.push({ key, name: name.slice(0, 60), color: col.color ?? null, isDone: col.isDone ?? false });
  }
  return out;
}

export const POSITION_STEP = 1024;
export const MIN_GAP = 1e-6;

export function positionAt(sorted: number[], index: number): number | null {
  const i = Math.max(0, Math.min(index, sorted.length));
  const before = sorted[i - 1];
  const after = sorted[i];
  if (before === undefined && after === undefined) return POSITION_STEP;
  if (before === undefined) return after! - POSITION_STEP;
  if (after === undefined) return before + POSITION_STEP;
  if (after - before < MIN_GAP * 2) return null;
  return (before + after) / 2;
}

export function renumbered(n: number): number[] {
  return Array.from({ length: n }, (_, i) => (i + 1) * POSITION_STEP);
}

export { taskKeyPrefix } from '@hive/contracts';

export const BOARD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const MAX_BOARDS = 50;

export function boardSlugFromName(name: string, taken: Iterable<string> = []): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[łŁ]/g, 'l')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'board';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

export function statusOnBoard(status: string, targetKeys: string[]): string {
  return targetKeys.includes(status) ? status : (targetKeys[0] ?? status);
}
