import type { DashboardActivityItem, DashboardContributor, Id } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable, type ServerMessage } from '../../sdk.ts';

/** names of the default columns, for a status without a column (PLQ-490: in the viewer's language) */
const DEFAULT_LABELS: Record<string, ServerMessage> = {
  backlog: sm('seed.column.backlog'),
  todo: sm('seed.column.todo'),
  in_progress: sm('seed.column.inProgress'),
  in_review: sm('seed.column.inReview'),
  done: sm('seed.column.done'),
};

/** a task counts as an error to fix when it came from Sentry (source, dedupe key or label) */
const SENTRY = `(t.source_kind = 'sentry' OR t.dedupe_key LIKE 'sentry:%' OR 'sentry' = ANY(t.labels))`;
const OPEN = `NOT EXISTS (SELECT 1 FROM task_columns c WHERE c.board_id = t.board_id AND c.key = t.status AND c.is_done)`;

/**
 * Dashboard contribution of the tasks module (PLAN §14): tasks per status (mine / the team's),
 * open Sentry errors with a 7-day trend, tasks waiting in review, recently finished tasks.
 */
export function tasksDashboard(db: Queryable): DashboardContributor {
  return {
    id: 'tasks',
    async collect(q) {
      const pid = q.projectId;
      const t = (m: ServerMessage) => renderServerMessage(q.locale ?? 'en', m);
      const byStatus = await db.unsafe<{ status: string; mine: number; team: number }[]>(
        `SELECT t.status, count(*) FILTER (WHERE t.assignee_kind = 'user' AND t.assignee_id = $2)::int AS mine, count(*)::int AS team
         FROM tasks t WHERE t.org_id = $1 AND ($3::uuid IS NULL OR t.project_id = $3) GROUP BY t.status`,
        [q.orgId, q.userId, pid] as never[],
      );
      const columns = await db.unsafe<{ key: string; name: string }[]>(
        `SELECT DISTINCT ON (key) key, name FROM task_columns WHERE org_id = $1 AND ($2::uuid IS NULL OR project_id = $2) ORDER BY key, position`,
        [q.orgId, pid] as never[],
      );
      const order = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
      const keys = [...new Set([...columns.map((c) => c.key), ...byStatus.map((s) => s.status)])].sort((a, b) => {
        const ia = order.indexOf(a);
        const ib = order.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
      });
      const mine: Record<string, number> = {};
      const team: Record<string, number> = {};
      for (const s of byStatus) {
        mine[s.status] = s.mine;
        team[s.status] = s.team;
      }

      const [errors] = await db.unsafe<{ open: number }[]>(`SELECT count(*)::int AS open FROM tasks t WHERE t.org_id = $1 AND ($2::uuid IS NULL OR t.project_id = $2) AND ${SENTRY} AND ${OPEN}`, [
        q.orgId,
        pid,
      ] as never[]);
      const perDayRows = await db.unsafe<{ day: number; n: number }[]>(
        `SELECT (current_date - t.created_at::date)::int AS day, count(*)::int AS n FROM tasks t
         WHERE t.org_id = $1 AND ($2::uuid IS NULL OR t.project_id = $2) AND ${SENTRY} AND t.created_at > current_date - 6
         GROUP BY 1`,
        [q.orgId, pid] as never[],
      );
      const perDay = Array.from({ length: 7 }, (_, i) => perDayRows.find((r) => r.day === 6 - i)?.n ?? 0);

      const [review] = await db.unsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM tasks t WHERE t.org_id = $1 AND ($2::uuid IS NULL OR t.project_id = $2) AND t.status = 'in_review'`, [
        q.orgId,
        pid,
      ] as never[]);

      const done = await db.unsafe<{ id: Id; number: number; title: string; projectId: Id; updatedAt: string }[]>(
        `SELECT t.id, t.number, t.title, t.project_id, t.updated_at FROM tasks t
         WHERE t.org_id = $1 AND ($2::uuid IS NULL OR t.project_id = $2) AND t.updated_at > now() - interval '3 days' AND NOT (${OPEN})
         ORDER BY t.updated_at DESC LIMIT 15`,
        [q.orgId, pid] as never[],
      );
      const activity: DashboardActivityItem[] = done.map((task) => ({
        key: `task_done:${task.id}`,
        kind: 'task_done',
        title: t(sm('card.taskDone', { number: task.number })),
        detail: task.title,
        link: `/tasks/${task.id}`,
        at: task.updatedAt,
        status: 'succeeded',
        projectId: task.projectId,
      }));

      return {
        activity,
        counters: {
          tasks: { columns: keys.map((k) => ({ key: k, label: columns.find((c) => c.key === k)?.name ?? (DEFAULT_LABELS[k] ? t(DEFAULT_LABELS[k]) : k) })), mine, team },
          errors: { open: errors?.open ?? 0, perDay },
          reviews: { pullRequests: 0, tasksInReview: review?.n ?? 0 },
        },
      };
    },
  };
}
