import type { Actor, CreateTaskInput, Id, Task, TasksService } from '@hive/contracts';
import type { RunRow } from '../types.ts';

export function taskAssignee(scope: Record<string, unknown> | undefined): Actor | null {
  const task = scope?.['task'];
  const a = task && typeof task === 'object' ? (task as Record<string, unknown>)['assignee'] : null;
  if (a && typeof a === 'object' && ((a as Actor).kind === 'user' || (a as Actor).kind === 'agent') && typeof (a as { id?: unknown }).id === 'string') return a as Actor;
  return null;
}

export function asActor(v: unknown, run: RunRow, scope?: Record<string, unknown>, admins?: Id[]): Actor | null {
  if (v === 'starter' || v === 'workflow_starter') {
    if (run.startedByKind === 'user' && run.startedById) return { kind: 'user', id: run.startedById };
    return run.actingUserId ? { kind: 'user', id: run.actingUserId } : null;
  }
  if (v === 'task_assignee') return taskAssignee(scope) ?? asActor('starter', run);
  if ((v === 'project_admins' || v === 'org_admins') && admins?.[0]) return { kind: 'user', id: admins[0] };
  if (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)) return { kind: 'user', id: v };
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    if ((o['kind'] === 'user' || o['kind'] === 'agent') && typeof o['id'] === 'string' && o['id']) return { kind: o['kind'], id: o['id'] };
  }
  return null;
}

export function createTaskOnce(tasks: TasksService, input: CreateTaskInput, key: string, actor: Actor): Promise<{ task: Task; reused: boolean }> {
  return tasks.createTaskDeduped({ ...input, dedupeKey: key }, actor);
}
