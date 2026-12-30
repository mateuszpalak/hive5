import { LINEAR_NO_PROJECT } from '@hive/contracts';
import type { Actor, Id, Task, TaskSourceKind } from '@hive/contracts';
import { compareText } from '@/shell';
import type { BoardResponse, BoardView, TaskBoard, TaskColumn } from './types';

export interface TaskFilters {
  assignee: string;
  label: string;
  source: 'all' | TaskSourceKind;
  linearProject: string;
  q: string;
}

export const EMPTY_FILTERS: TaskFilters = { assignee: 'all', label: 'all', source: 'all', linearProject: 'all', q: '' };

export interface LinearProjectOption {
  id: string;
  name: string | null;
}

export function linearProjectOf(task: Pick<Task, 'context' | 'source'>): LinearProjectOption | null {
  if (task.source.kind !== 'linear') return null;
  const linear = task.context['linear'] as { projectId?: string | null; projectName?: string | null } | undefined;
  if (linear?.projectId === undefined) return null;
  return { id: linear.projectId ?? LINEAR_NO_PROJECT, name: linear.projectName ?? null };
}

export function collectLinearProjects(tasks: readonly Task[]): LinearProjectOption[] {
  const found = new Map<string, LinearProjectOption>();
  for (const task of tasks) {
    const project = linearProjectOf(task);
    if (project && !found.has(project.id)) found.set(project.id, project);
  }
  return [...found.values()].sort((a, b) => Number(a.id === LINEAR_NO_PROJECT) - Number(b.id === LINEAR_NO_PROJECT) || compareText(a.name ?? '', b.name ?? ''));
}

export function hasActiveFilters(f: TaskFilters): boolean {
  return f.assignee !== 'all' || f.label !== 'all' || f.source !== 'all' || f.linearProject !== 'all' || f.q.trim() !== '';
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
  if (f.linearProject !== 'all' && linearProjectOf(task)?.id !== f.linearProject) return false;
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

export function positionAt(sorted: number[], index: number): number {
  const i = Math.max(0, Math.min(index, sorted.length));
  const before = sorted[i - 1];
  const after = sorted[i];
  if (before === undefined && after === undefined) return POSITION_STEP;
  if (before === undefined) return after! - POSITION_STEP;
  if (after === undefined) return before + POSITION_STEP;
  return (before + after) / 2;
}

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

export function inView(view: Pick<BoardResponse, 'board'>, task: Pick<Task, 'boardId' | 'hidden'>): boolean {
  if (task.hidden) return false;
  if (!view.board) return true;
  return task.boardId === view.board.id;
}

export function pickView(boards: TaskBoard[] | undefined, remembered: BoardView | undefined | null): BoardView | null {
  if (!remembered) return null;
  if (remembered === 'all') return boards && boards.length < 2 ? null : 'all';
  if (!boards) return remembered;
  return boards.some((b) => b.id === remembered) ? remembered : null;
}

export function boardSwitcherKind(count: number): 'none' | 'tabs' | 'select' {
  if (count < 2) return 'none';
  return count <= 4 ? 'tabs' : 'select';
}

export function statusFor(columns: TaskColumn[], wanted: string | undefined): string {
  if (wanted && columns.some((c) => c.key === wanted)) return wanted;
  return columns[0]?.key ?? wanted ?? 'backlog';
}

export function toggleRepo(ids: readonly Id[], repoId: Id): Id[] {
  return ids.includes(repoId) ? ids.filter((id) => id !== repoId) : [...ids, repoId];
}
