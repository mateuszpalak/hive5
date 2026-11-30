import type { Actor, Id, Task, TaskSourceKind } from '@hive/contracts';
import { compareText } from '@/shell';
import type { BoardResponse, BoardView, TaskBoard, TaskColumn } from './types';

/** Pure board logic shared by the board, filters and optimistic updates. */

export interface TaskFilters {
  /** 'all' | 'me' | 'none' | 'user:<id>' | 'agent:<id>' */
  assignee: string;
  /** 'all' or a label */
  label: string;
  source: 'all' | TaskSourceKind;
  q: string;
}

export const EMPTY_FILTERS: TaskFilters = { assignee: 'all', label: 'all', source: 'all', q: '' };

export function hasActiveFilters(f: TaskFilters): boolean {
  return f.assignee !== 'all' || f.label !== 'all' || f.source !== 'all' || f.q.trim() !== '';
}

export function actorKey(a: Actor | null): string {
  if (!a) return 'none';
  return a.kind === 'system' ? 'system' : `${a.kind}:${a.id}`;
}

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

export function matchesFilters(task: Task, f: TaskFilters, meId: Id, keyPrefix = ''): boolean {
  if (f.assignee !== 'all') {
    const want = f.assignee === 'me' ? `user:${meId}` : f.assignee;
    if (actorKey(task.assignee) !== want) return false;
  }
  if (f.label !== 'all' && !task.labels.some((l) => l.toLowerCase() === f.label.toLowerCase())) return false;
  if (f.source !== 'all' && task.source.kind !== f.source) return false;
  const q = fold(f.q.trim());
  if (q) {
    const key = keyPrefix ? `${keyPrefix}-${task.number}`.toLowerCase() : '';
    const hay = fold(`${task.title}\n${task.description}\n${task.labels.join(' ')}`);
    const numberHit = /^#?\d+$/.test(q) && String(task.number) === q.replace('#', '');
    if (!hay.includes(q) && !numberHit && !(key && key.includes(q))) return false;
  }
  return true;
}

export function byPosition(a: Task, b: Task): number {
  return a.position - b.position || a.number - b.number;
}

/** Tasks grouped by column key, sorted by position. Unknown statuses land in the first column. */
export function groupByColumn(tasks: Task[], columns: TaskColumn[]): Record<string, Task[]> {
  const out: Record<string, Task[]> = Object.fromEntries(columns.map((c) => [c.key, [] as Task[]]));
  const first = columns[0]?.key;
  for (const t of tasks) {
    const key = t.status in out ? t.status : first;
    if (key) out[key]!.push(t);
  }
  for (const key of Object.keys(out)) out[key]!.sort(byPosition);
  return out;
}

/**
 * Index for the server's move endpoint (position among ALL tasks of the target column, without the
 * moved one) from the neighbours visible in the possibly filtered column.
 */
export function serverIndex(fullColumnIds: Id[], movingId: Id, prevId: Id | null, nextId: Id | null): number {
  const ids = fullColumnIds.filter((id) => id !== movingId);
  if (nextId) {
    const i = ids.indexOf(nextId);
    if (i >= 0) return i;
  }
  if (prevId) {
    const i = ids.indexOf(prevId);
    if (i >= 0) return i + 1;
  }
  return nextId ? 0 : ids.length;
}

export const POSITION_STEP = 1024;

/** Same algorithm as the server: midpoint between neighbours, step at the ends. */
export function positionAt(sorted: number[], index: number): number {
  const i = Math.max(0, Math.min(index, sorted.length));
  const before = sorted[i - 1];
  const after = sorted[i];
  if (before === undefined && after === undefined) return POSITION_STEP;
  if (before === undefined) return after! - POSITION_STEP;
  if (after === undefined) return before + POSITION_STEP;
  return (before + after) / 2;
}

/** Optimistically move a task to `status` at `index` (index among the other tasks of that column). */
export function moveTaskLocally(tasks: Task[], taskId: Id, status: string, index: number): Task[] {
  const moving = tasks.find((t) => t.id === taskId);
  if (!moving) return tasks;
  const others = tasks
    .filter((t) => t.status === status && t.id !== taskId)
    .sort(byPosition)
    .map((t) => t.position);
  const position = positionAt(others, index);
  return tasks.map((t) => (t.id === taskId ? { ...t, status, position } : t));
}

/** "web-app" → "WEBA" (same as the server's task key prefix). */
export function taskKeyPrefix(projectSlug: string): string {
  const letters = projectSlug.replace(/[^a-z0-9]/gi, '').toUpperCase();
  return letters.slice(0, 4) || 'TASK';
}

export function upsertTask(tasks: Task[], task: Task): Task[] {
  const i = tasks.findIndex((t) => t.id === task.id);
  if (i < 0) return [...tasks, task];
  const copy = tasks.slice();
  copy[i] = task;
  return copy;
}

/** Labels used on the board, most frequent first. */
export function collectLabels(tasks: Task[]): string[] {
  const counts = new Map<string, { label: string; n: number }>();
  for (const t of tasks)
    for (const l of t.labels) {
      const k = l.toLowerCase();
      const e = counts.get(k);
      if (e) e.n++;
      else counts.set(k, { label: l, n: 1 });
    }
  return [...counts.values()].sort((a, b) => b.n - a.n || compareText(a.label, b.label)).map((e) => e.label);
}

// ---- boards (D36) ----------------------------------------------------------------------------

/** Does a cached board view show this task? (older servers: one board, always) */
export function inView(view: Pick<BoardResponse, 'board'>, task: Pick<Task, 'boardId'>): boolean {
  if (!view.board) return true;
  return task.boardId === view.board.id;
}

/** The view to open: the remembered one while it still exists, else the default board (null). */
export function pickView(boards: TaskBoard[] | undefined, remembered: BoardView | undefined | null): BoardView | null {
  if (!remembered) return null;
  if (remembered === 'all') return boards && boards.length < 2 ? null : 'all';
  if (!boards) return remembered;
  return boards.some((b) => b.id === remembered) ? remembered : null;
}

/** Board selector: tabs while they fit (≤ 4 boards), a select beyond that. Hidden with one board. */
export function boardSwitcherKind(count: number): 'none' | 'tabs' | 'select' {
  if (count < 2) return 'none';
  return count <= 4 ? 'tabs' : 'select';
}

/** Status for a task created on (or moved to) a board: the wanted column when the board has it, else its first. */
export function statusFor(columns: TaskColumn[], wanted: string | undefined): string {
  if (wanted && columns.some((c) => c.key === wanted)) return wanted;
  return columns[0]?.key ?? wanted ?? 'backlog';
}

/** PLQ-453 (D36): add or remove a repository from a board's default repositories (order kept). */
export function toggleRepo(ids: readonly Id[], repoId: Id): Id[] {
  return ids.includes(repoId) ? ids.filter((id) => id !== repoId) : [...ids, repoId];
}
