import {
  withoutConversationTranscripts,
  type Actor,
  type Id,
  type JsonObject,
  type NewTaskContext,
  type Task,
  type TaskContext,
  type TaskLink,
  type TaskPriority,
  type TaskSourceKind,
} from '@hive/contracts';
import type { TaskActivity, TaskActivityKind, TaskBoard, TaskColumn, TaskComment } from './types.ts';

export const TASK_COLS =
  'id, org_id, project_id, board_id, repo_id, number, title, description, status, priority, assignee_kind, assignee_id, labels, source_kind, source_external_id, source_url, context, links, position, created_by_kind, created_by_id, due_at, created_at, updated_at, source_hidden';

export interface TaskRow {
  id: Id;
  orgId: Id;
  projectId: Id;
  boardId: Id;
  repoId: Id | null;
  number: number;
  title: string;
  description: string;
  status: string;
  priority: TaskPriority;
  assigneeKind: 'user' | 'agent' | null;
  assigneeId: Id | null;
  labels: string[];
  sourceKind: TaskSourceKind;
  sourceExternalId: string | null;
  sourceUrl: string | null;
  context: NewTaskContext;
  links: TaskLink[];
  position: number;
  createdByKind: Actor['kind'];
  createdById: Id | null;
  dueAt: string | null;
  createdAt: string;
  updatedAt: string;
  sourceHidden: boolean;
}

export function actorFrom(kind: Actor['kind'], id: Id | null): Actor {
  if (kind === 'system' || !id) return { kind: 'system' };
  return { kind, id };
}

export function actorCols(actor: Actor): { kind: Actor['kind']; id: Id | null } {
  return actor.kind === 'system' ? { kind: 'system', id: null } : { kind: actor.kind, id: actor.id };
}

export function contextToStore(next: TaskContext, stored: NewTaskContext): NewTaskContext {
  const { conversation, ...rest } = next;
  if (!conversation) return rest;
  const kept = stored.conversation;
  const same = kept?.channelId === conversation.channelId && kept.messageId === conversation.messageId;
  return { ...rest, conversation: { ...conversation, transcript: same ? kept.transcript : '' } };
}

export function rowToTask(r: TaskRow): Task {
  const source: Task['source'] = { kind: r.sourceKind };
  if (r.sourceExternalId) source.externalId = r.sourceExternalId;
  if (r.sourceUrl) source.url = r.sourceUrl;
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    boardId: r.boardId,
    repoId: r.repoId ?? null,
    number: r.number,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    assignee: r.assigneeKind && r.assigneeId ? { kind: r.assigneeKind, id: r.assigneeId } : null,
    labels: r.labels ?? [],
    source,
    context: withoutConversationTranscripts(r.context ?? {}),
    links: r.links ?? [],
    position: Number(r.position),
    createdBy: actorFrom(r.createdByKind, r.createdById),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    dueAt: r.dueAt,
    ...(r.sourceHidden ? { hidden: true } : {}),
  };
}

export interface ColumnRow {
  id: Id;
  projectId: Id;
  boardId: Id;
  key: string;
  name: string;
  color: string | null;
  position: number;
  isDone: boolean;
}

export function rowToColumn(r: ColumnRow): TaskColumn {
  return { id: r.id, projectId: r.projectId, boardId: r.boardId, key: r.key, name: r.name, color: r.color, position: r.position, isDone: r.isDone };
}

export const BOARD_COLS = 'id, org_id, project_id, name, slug, description, team, position, is_default, default_repo_ids, linear_team, created_at, updated_at';

export const COLUMN_COLS = 'id, project_id, board_id, key, name, color, position, is_done';

export interface BoardRow {
  id: Id;
  orgId: Id;
  projectId: Id;
  name: string;
  slug: string;
  description: string;
  team: string | null;
  position: number;
  isDefault: boolean;
  defaultRepoIds: Id[] | null;
  linearTeam: string | null;
  createdAt: string;
  updatedAt: string;
}

export function rowToBoard(r: BoardRow): TaskBoard {
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    name: r.name,
    slug: r.slug,
    description: r.description,
    team: r.team,
    position: r.position,
    isDefault: r.isDefault,
    defaultRepoIds: r.defaultRepoIds ?? [],
    linearTeam: r.linearTeam ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export interface CommentRow {
  id: Id;
  taskId: Id;
  authorKind: Actor['kind'];
  authorId: Id | null;
  body: string;
  metadata: JsonObject;
  editedAt: string | null;
  createdAt: string;
}

export function rowToComment(r: CommentRow): TaskComment {
  return { id: r.id, taskId: r.taskId, author: actorFrom(r.authorKind, r.authorId), body: r.body, metadata: r.metadata ?? {}, editedAt: r.editedAt, createdAt: r.createdAt };
}

export interface ActivityRow {
  id: Id;
  taskId: Id;
  actorKind: Actor['kind'];
  actorId: Id | null;
  kind: TaskActivityKind;
  data: JsonObject;
  createdAt: string;
}

export function rowToActivity(r: ActivityRow): TaskActivity {
  return { id: r.id, taskId: r.taskId, actor: actorFrom(r.actorKind, r.actorId), kind: r.kind, data: r.data ?? {}, createdAt: r.createdAt };
}

export function sameActor(a: Actor | null, b: Actor | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'system' || b.kind === 'system') return a.kind === b.kind;
  return a.kind === b.kind && a.id === b.id;
}

export function sameLabels(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

export function cleanLabels(labels: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    const l = raw.trim().slice(0, 40);
    if (!l || seen.has(l.toLowerCase())) continue;
    seen.add(l.toLowerCase());
    out.push(l);
  }
  return out.slice(0, 20);
}
