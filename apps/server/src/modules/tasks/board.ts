/**
 * Pure board logic (no I/O): default columns, column validation, positions.
 */

export interface ColumnSpec {
  key: string;
  name: string;
  color: string | null;
  isDone: boolean;
}

export const DEFAULT_COLUMNS: readonly ColumnSpec[] = [
  { key: 'backlog', name: 'Backlog', color: '#9ca3af', isDone: false },
  { key: 'todo', name: 'Do zrobienia', color: '#2563eb', isDone: false },
  { key: 'in_progress', name: 'W toku', color: '#f59e0b', isDone: false },
  { key: 'in_review', name: 'W przeglądzie', color: '#8b5cf6', isDone: false },
  { key: 'done', name: 'Gotowe', color: '#16a34a', isDone: true },
];

export const COLUMN_KEY_RE = /^[a-z0-9][a-z0-9_]{0,39}$/;
export const MAX_COLUMNS = 20;

/** "W przeglądzie QA" → "w_przegladzie_qa" (stable key for a new column). */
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

/**
 * Normalize a requested column list: assign keys to new columns, de-duplicate keys, keep order.
 * Throws an Error with a Polish message when the list is invalid.
 */
export function normalizeColumns(input: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[]): ColumnSpec[] {
  if (input.length === 0) throw new Error('Tablica musi mieć co najmniej jedną kolumnę');
  if (input.length > MAX_COLUMNS) throw new Error(`Maksymalnie ${MAX_COLUMNS} kolumn`);
  const used = new Set<string>();
  const out: ColumnSpec[] = [];
  for (const col of input) {
    const name = col.name.trim();
    if (!name) throw new Error('Nazwa kolumny nie może być pusta');
    let key = col.key?.trim() || columnKeyFromName(name);
    if (!COLUMN_KEY_RE.test(key)) throw new Error(`Niepoprawny klucz kolumny: ${key}`);
    if (used.has(key)) {
      if (col.key) throw new Error(`Zduplikowany klucz kolumny: ${key}`);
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
/** Below this gap we renumber the column instead of bisecting further. */
export const MIN_GAP = 1e-6;

/**
 * Position for an item inserted at `index` into a column whose other items have the given
 * positions (sorted ascending). Returns null when there is no room (caller renumbers).
 */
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

/** Evenly spaced positions for n items. */
export function renumbered(n: number): number[] {
  return Array.from({ length: n }, (_, i) => (i + 1) * POSITION_STEP);
}

/** "web-app" → "WEB" style prefix used for task keys (WEB-12). */
export function taskKeyPrefix(projectSlug: string): string {
  const letters = projectSlug.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return letters.slice(0, 4) || 'TASK';
}

export const BOARD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const MAX_BOARDS = 50;

/** „Zespół Płatności” → "zespol-platnosci" (stable board slug, unique within the project). */
export function boardSlugFromName(name: string, taken: Iterable<string> = []): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[łŁ]/g, 'l')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'tablica';
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/**
 * Status of a task that moves to another board: the same column key when the target board has it,
 * otherwise the target board's first column (D36: a task keeps its number when it changes boards).
 */
export function statusOnBoard(status: string, targetKeys: string[]): string {
  return targetKeys.includes(status) ? status : (targetKeys[0] ?? status);
}
