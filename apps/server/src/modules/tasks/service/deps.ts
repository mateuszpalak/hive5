import { randomUUID } from 'node:crypto';
import type { HiveNotification, Id, Task } from '@hive/contracts';
import type { ModuleContext, Queryable, Localizable } from '../../../sdk.ts';
import { renderLocalizable } from '../../../sdk.ts';
import { POSITION_STEP, taskKeyPrefix } from '../board.ts';
import { rowToTask, TASK_COLS, type TaskRow } from '../repo.ts';

export interface TasksDeps {
  ctx: ModuleContext;
  db: ModuleContext['db'];
  bus: ModuleContext['bus'];
  log: ModuleContext['log'];
  background(label: string, fn: () => Promise<unknown>): void;
  idle(): Promise<void>;
  audience(projectId: Id): { audience: { project: Id } };
  notify(userIds: Id[], n: { title: Localizable; body: Localizable; link: string }): Promise<void>;
  loadRow(q: Queryable, taskId: Id, lock?: boolean): Promise<TaskRow | null>;
  getTask(taskId: Id): Promise<Task | null>;
  taskKey(task: Pick<Task, 'projectId' | 'number'>): Promise<string>;
  appendPosition(q: Queryable, boardId: Id, status: string): Promise<number>;
}

export function createTasksDeps(ctx: ModuleContext): TasksDeps {
  const { db, bus, log } = ctx;
  const pending = new Set<Promise<unknown>>();

  const background = (label: string, fn: () => Promise<unknown>) => {
    const p: Promise<void> = fn()
      .then(() => undefined)
      .catch((err: unknown) => log.error({ err }, `tasks: ${label} failed`))
      .finally(() => pending.delete(p));
    pending.add(p);
  };

  const audience = (projectId: Id) => ({ audience: { project: projectId } });

  async function notify(userIds: Id[], n: { title: Localizable; body: Localizable; link: string }): Promise<void> {
    for (const userId of new Set(userIds)) {
      const locale = await ctx.identity.localeOf(userId);
      const notification: HiveNotification = {
        id: randomUUID(),
        kind: 'task',
        createdAt: new Date().toISOString(),
        title: renderLocalizable(locale, n.title),
        body: renderLocalizable(locale, n.body),
        link: n.link,
      };
      await bus.emit('notification', { notification }, { audience: { users: [userId] } });
    }
  }

  async function loadRow(q: Queryable, taskId: Id, lock = false): Promise<TaskRow | null> {
    const rows = lock
      ? await q.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE id = $1 FOR UPDATE`, [taskId])
      : await q.unsafe<TaskRow[]>(`SELECT ${TASK_COLS} FROM tasks WHERE id = $1`, [taskId]);
    return rows[0] ?? null;
  }

  async function getTask(taskId: Id): Promise<Task | null> {
    const row = await loadRow(db, taskId);
    return row ? rowToTask(row) : null;
  }

  async function taskKey(task: Pick<Task, 'projectId' | 'number'>): Promise<string> {
    const project = await ctx.identity.getProject(task.projectId);
    return `${taskKeyPrefix(project?.slug ?? 'task')}-${task.number}`;
  }

  async function appendPosition(q: Queryable, boardId: Id, status: string): Promise<number> {
    const [row] = await q<{ max: number | null }[]>`SELECT max(position) AS max FROM tasks WHERE board_id = ${boardId} AND status = ${status}`;
    return (row?.max ?? 0) + POSITION_STEP;
  }

  return {
    ctx,
    db,
    bus,
    log,
    background,
    async idle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
    audience,
    notify,
    loadRow,
    getTask,
    taskKey,
    appendPosition,
  };
}
