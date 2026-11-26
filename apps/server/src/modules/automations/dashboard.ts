import type { DashboardContributor, Id } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

/** PR actions after which the pull request waits for a review */
const AWAITING = ['opened', 'reopened', 'ready_for_review', 'synchronize', 'review_requested'];

/**
 * Dashboard contribution of the automations module (PLAN §14): enabled automations whose last run
 * failed, and pull requests awaiting review (from GitHub deliveries seen in the last 14 days:
 * the latest action of each PR decides).
 */
export function automationsDashboard(db: Queryable): DashboardContributor {
  return {
    id: 'automations',
    async collect(q) {
      const failing = await db<{ id: Id; name: string; error: string | null; at: string | null }[]>`
        SELECT a.id, a.name, r.error, coalesce(r.finished_at, r.started_at) AS at
        FROM automations a
        JOIN LATERAL (SELECT status, error, started_at, finished_at FROM automation_runs WHERE automation_id = a.id ORDER BY started_at DESC LIMIT 1) r ON true
        WHERE a.org_id = ${q.orgId} AND a.enabled AND r.status = 'failed'
          ${q.projectId ? db`AND (a.project_id IS NULL OR a.project_id = ${q.projectId})` : db``}
        ORDER BY at DESC NULLS LAST LIMIT 20`;
      const [prs] = await db<{ n: number }[]>`
        WITH ev AS (
          SELECT substring(item_key FROM '^github:([^:]+#[0-9]+):') AS pr, substring(item_key FROM '^github:[^:]+#[0-9]+:([a-z_]+)') AS action, seen_at
          FROM automation_seen_events
          WHERE org_id = ${q.orgId} AND channel = 'github' AND item_key LIKE 'github:%#%' AND seen_at > now() - interval '14 days'
        ), latest AS (
          SELECT DISTINCT ON (pr) pr, action FROM ev WHERE pr IS NOT NULL ORDER BY pr, seen_at DESC
        )
        SELECT count(*)::int AS n FROM latest WHERE action = ANY(${AWAITING}::text[])`;
      return {
        counters: {
          automations: { failing: failing.length, items: failing.map((f) => ({ id: f.id, name: f.name, error: f.error, at: f.at })) },
          reviews: { pullRequests: prs?.n ?? 0, tasksInReview: 0 },
        },
      };
    },
  };
}
