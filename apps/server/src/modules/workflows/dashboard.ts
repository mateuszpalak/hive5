import { roleAtLeast, type DashboardActivityItem, type DashboardContributor, type DashboardDecision, type Id } from '@hive/contracts';
import type { ModuleContext, ServerMessage } from '../../sdk.ts';
import { renderServerMessage, sm } from '../../sdk.ts';
import { cardSummary, waitingFor } from './gate-rules.ts';
import * as store from './store.ts';

/**
 * Dashboard contribution of the workflows module (PLAN §14): gates waiting for the person,
 * "Review manually" steps they decide, human_task steps assigned to them, run counters, and
 * finished runs / new artifacts.
 */
export function workflowsDashboard(ctx: ModuleContext): DashboardContributor {
  const { db } = ctx;
  return {
    id: 'workflows',
    async collect(q) {
      const project = (pid: Id | null) => !q.projectId || pid === q.projectId;
      // PLQ-490 (D42): cards in the viewer's language
      const t = (m: ServerMessage) => renderServerMessage(q.locale ?? 'en', m);
      const admin = roleAtLeast(q.role, 'admin');
      const gates = (await store.listPendingApprovals(db, q.orgId, { userId: q.userId })).filter((g) => project(g.projectId));
      const decisions: DashboardDecision[] = gates.map((g) => {
        // v3 (PLAN §15.1 p.12): the rules card in short: "Rules: 2 of 4 · waiting for: …"
        const summary = g.card ? cardSummary(g.card) : null;
        const waiting = g.card ? waitingFor(g.card) : [];
        const names = `${waiting.slice(0, 3).join(', ')}${waiting.length > 3 ? '…' : ''}`;
        const rules = summary
          ? t(waiting.length ? sm('card.gateRulesWaiting', { met: summary.met, total: summary.total, names }) : sm('card.gateRules', { met: summary.met, total: summary.total }))
          : '';
        const detail = [g.criteria.slice(0, 240), rules].filter(Boolean).join('\n');
        return {
          key: `workflow_gate:${g.id}`,
          kind: 'workflow_gate',
          title: g.title,
          ...(detail ? { detail } : {}),
          link: `/workflows/runs/${g.runId}`,
          createdAt: g.createdAt,
          projectId: g.projectId,
          ref: {
            runId: g.runId,
            nodeId: g.nodeId,
            ...(summary ? { rulesMet: String(summary.met), rulesTotal: String(summary.total), rulesSatisfied: String(g.card!.satisfied) } : {}),
          },
          from: g.workflowName,
        };
      });

      const reviews = await db<{ runId: Id; nodeId: string; reason: string | null; requestedAt: string | null; workflowName: string; projectId: Id | null; updatedAt: string }[]>`
        SELECT s.run_id, s.node_id, s.review ->> 'reason' AS reason, s.review ->> 'requestedAt' AS requested_at, w.name AS workflow_name, r.project_id, s.updated_at
        FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id JOIN workflows w ON w.id = r.workflow_id
        WHERE r.org_id = ${q.orgId} AND s.status = 'needs_review'
          ${admin ? db`` : db`AND (r.acting_user_id = ${q.userId} OR (r.started_by_kind = 'user' AND r.started_by_id = ${q.userId}))`}
        ORDER BY s.updated_at DESC LIMIT 30`;
      for (const r of reviews.filter((x) => project(x.projectId))) {
        decisions.push({
          key: `workflow_review:${r.runId}:${r.nodeId}`,
          kind: 'workflow_review',
          title: t(sm('card.workflowReview', { step: r.nodeId })),
          ...(r.reason ? { detail: r.reason } : {}),
          link: `/workflows/runs/${r.runId}`,
          createdAt: r.requestedAt ?? r.updatedAt,
          projectId: r.projectId,
          ref: { runId: r.runId, nodeId: r.nodeId },
          from: r.workflowName,
        });
      }

      // human_task steps: the task decides who is assigned
      const humans = await db<{ runId: Id; nodeId: string; taskId: string | null; workflowName: string; projectId: Id | null; updatedAt: string }[]>`
        SELECT s.run_id, s.node_id, s.meta ->> 'taskId' AS task_id, w.name AS workflow_name, r.project_id, s.updated_at
        FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id JOIN workflows w ON w.id = r.workflow_id
        WHERE r.org_id = ${q.orgId} AND s.node_kind = 'human_task' AND s.status IN ('blocked', 'running') AND r.status IN ('running', 'blocked')
        ORDER BY s.updated_at DESC LIMIT 50`;
      const tasks = ctx.services.optional('tasks');
      for (const h of humans.filter((x) => project(x.projectId))) {
        const task = h.taskId && tasks ? await tasks.getTask(h.taskId).catch(() => null) : null;
        if (!task || task.assignee?.kind !== 'user' || task.assignee.id !== q.userId) continue;
        decisions.push({
          key: `human_task:${h.runId}:${h.nodeId}`,
          kind: 'human_task',
          title: task.title,
          link: `/workflows/runs/${h.runId}`,
          createdAt: h.updatedAt,
          projectId: h.projectId,
          ref: { runId: h.runId, nodeId: h.nodeId, taskId: task.id },
          from: h.workflowName,
        });
      }

      const [counts] = await db<{ running: number; blocked: number; failed: number }[]>`
        SELECT count(*) FILTER (WHERE status IN ('pending', 'running'))::int AS running,
               count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
               count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '7 days')::int AS failed
        FROM workflow_runs WHERE org_id = ${q.orgId} ${q.projectId ? db`AND project_id = ${q.projectId}` : db``}`;

      // PLQ-608 (D66): every member sees that a run finished; its error only participants and admins
      const finished = await db<{ id: Id; status: string; name: string; finishedAt: string; projectId: Id | null; error: string | null }[]>`
        SELECT r.id, r.status, w.name, r.finished_at, r.project_id,
               CASE WHEN ${admin}::boolean OR ${store.participantSql(db, q.userId)} THEN left(r.error, 200) END AS error
        FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
        WHERE r.org_id = ${q.orgId} AND r.finished_at > now() - interval '3 days' ${q.projectId ? db`AND r.project_id = ${q.projectId}` : db``}
        ORDER BY r.finished_at DESC LIMIT 20`;
      // PLQ-608 (D66): what a run produced (artifacts) only for its participants
      const artifacts = await db<{ id: Id; runId: Id; title: string; createdAt: string; projectId: Id | null; workflowName: string }[]>`
        SELECT a.id, a.run_id, a.title, a.created_at, r.project_id, w.name AS workflow_name
        FROM workflow_artifacts a JOIN workflow_runs r ON r.id = a.run_id JOIN workflows w ON w.id = r.workflow_id
        WHERE r.org_id = ${q.orgId} AND a.created_at > now() - interval '3 days' ${q.projectId ? db`AND r.project_id = ${q.projectId}` : db``}
          AND ${store.participantSql(db, q.userId)}
        ORDER BY a.created_at DESC LIMIT 20`;
      const activity: DashboardActivityItem[] = [
        ...finished.map((r) => ({
          key: `workflow_run:${r.id}`,
          kind: (/deploy|wdroż/i.test(r.name) ? 'deploy' : 'workflow_finished') as DashboardActivityItem['kind'],
          title: t(
            r.status === 'succeeded'
              ? sm('card.workflowFinished', { name: r.name })
              : r.status === 'cancelled'
                ? sm('card.workflowCancelled', { name: r.name })
                : sm('card.workflowFailed', { name: r.name }),
          ),
          ...(r.error ? { detail: r.error } : {}),
          link: `/workflows/runs/${r.id}`,
          at: r.finishedAt,
          status: (r.status === 'succeeded' ? 'succeeded' : r.status === 'cancelled' ? 'cancelled' : 'failed') as DashboardActivityItem['status'],
          projectId: r.projectId,
        })),
        ...artifacts.map((a) => ({
          key: `artifact:${a.id}`,
          kind: 'artifact' as const,
          title: t(sm('card.newArtifact', { title: a.title })),
          detail: a.workflowName,
          link: `/workflows/runs/${a.runId}`,
          at: a.createdAt,
          status: 'info' as const,
          projectId: a.projectId,
        })),
      ];
      return { decisions, activity, counters: { workflows: counts ?? { running: 0, blocked: 0, failed: 0 } } };
    },
  };
}
