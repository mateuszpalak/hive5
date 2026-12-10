import type { Actor, Id, JsonObject } from '@hive/contracts';
import { badRequest, forbidden, notFound, sm } from '../../../sdk.ts';
import { actorCols, rowToComment, sameActor, type CommentRow } from '../repo.ts';
import type { TaskComment } from '../types.ts';
import type { TasksDeps } from './deps.ts';

export type TaskComments = ReturnType<typeof createTaskComments>;

export function createTaskComments(deps: Pick<TasksDeps, 'ctx' | 'db' | 'bus' | 'audience' | 'notify' | 'getTask' | 'taskKey'>) {
  const { ctx, db, bus, audience, notify, getTask, taskKey } = deps;

  async function addComment(taskId: Id, body: string, author: Actor, metadata: JsonObject = {}): Promise<TaskComment> {
    const text = body.trim();
    if (!text) throw badRequest(sm('commentCannotEmpty'));
    const task = await getTask(taskId);
    if (!task) throw notFound(sm('taskNotFound'));
    const a = actorCols(author);
    const [row] = await db<CommentRow[]>`
      INSERT INTO task_comments (org_id, task_id, author_kind, author_id, body, metadata)
      VALUES (${task.orgId}, ${taskId}, ${a.kind}, ${a.id}, ${text.slice(0, 50_000)}, ${db.json(metadata as never)})
      RETURNING id, task_id, author_kind, author_id, body, metadata, edited_at, created_at`;
    const comment = rowToComment(row!);
    await bus.emit('task.comment.created', { boardId: task.boardId, taskId, projectId: task.projectId, comment }, audience(task.projectId));
    if (task.assignee?.kind === 'user' && !sameActor(task.assignee, author)) {
      await notify([task.assignee.id], { title: sm('notify.taskComment', { task: await taskKey(task) }), body: text.slice(0, 200), link: `/tasks/${task.id}` });
    }
    return comment;
  }

  async function getComment(commentId: Id): Promise<TaskComment | null> {
    const [row] = await db<CommentRow[]>`SELECT id, task_id, author_kind, author_id, body, metadata, edited_at, created_at FROM task_comments WHERE id = ${commentId}`;
    return row ? rowToComment(row) : null;
  }

  async function updateComment(commentId: Id, body: string, actor: Actor): Promise<TaskComment> {
    const existing = await getComment(commentId);
    if (!existing) throw notFound(sm('commentNotFound'));
    if (!sameActor(existing.author, actor)) throw forbidden(sm('editOnlyOwnComments'));
    const text = body.trim();
    if (!text) throw badRequest(sm('commentCannotEmpty'));
    const [row] = await db<CommentRow[]>`
      UPDATE task_comments SET body = ${text.slice(0, 50_000)}, edited_at = now() WHERE id = ${commentId}
      RETURNING id, task_id, author_kind, author_id, body, metadata, edited_at, created_at`;
    const comment = rowToComment(row!);
    const task = await getTask(comment.taskId);
    if (task) await bus.emit('task.comment.updated', { boardId: task.boardId, taskId: task.id, projectId: task.projectId, comment }, audience(task.projectId));
    return comment;
  }

  async function deleteComment(commentId: Id, actor: Actor): Promise<void> {
    const existing = await getComment(commentId);
    if (!existing) throw notFound(sm('commentNotFound'));
    const task = await getTask(existing.taskId);
    let allowed = sameActor(existing.author, actor);
    if (!allowed && actor.kind === 'user' && task) {
      const role = await ctx.identity.getOrgRole(actor.id, task.orgId);
      allowed = role === 'admin' || role === 'owner';
    }
    if (!allowed) throw forbidden(sm('deleteOnlyOwnComments'));
    await db`DELETE FROM task_comments WHERE id = ${commentId}`;
    if (task) await bus.emit('task.comment.deleted', { boardId: task.boardId, taskId: task.id, projectId: task.projectId, commentId }, audience(task.projectId));
  }

  async function listComments(taskId: Id): Promise<TaskComment[]> {
    const rows = await db<CommentRow[]>`
      SELECT id, task_id, author_kind, author_id, body, metadata, edited_at, created_at FROM task_comments WHERE task_id = ${taskId} ORDER BY seq`;
    return rows.map(rowToComment);
  }

  return { addComment, getComment, updateComment, deleteComment, listComments };
}
