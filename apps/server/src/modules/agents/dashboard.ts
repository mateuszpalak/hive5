import { approvalRisk, riskToRef, roleAtLeast, type DashboardActivityItem, type DashboardContributor, type DashboardDecision, type Id } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable, type ServerLocale } from '../../sdk.ts';
import { createUsageService } from './usage.ts';

/**
 * Dashboard contribution of the agents module (PLAN §14): tool approvals waiting for the person
 * (ask-first prompts of runs on their account), agents working now, and recently finished runs
 * the person may see (their own / executed for them / org-level runs), and (v3, PLAN §15.1 p.8)
 * the token use and cost of agent turns: the viewer's own, or the whole org for admins.
 */
/** decisions waiting for the viewer, written in their language (PLQ-490) */
type DecisionSource = (orgId: Id, userId: Id, locale: ServerLocale) => Promise<DashboardDecision[]>;

export function agentsDashboard(
  db: Queryable,
  extra: {
    proposals?: DecisionSource;
    limitPauses?: DecisionSource;
    chainBrakes?: DecisionSource;
    /** PLQ-561 PR 7: decide-and-report flows parked at their budget */
    flowBudgets?: DecisionSource;
    plans?: DecisionSource;
    autoDecided?: (orgId: Id, userId: Id) => Promise<{ today: number; since: string }>;
    agentDecisions?: (orgId: Id, userId: Id) => Promise<{ unreviewed: number; today: number; latestRunId: Id | null }>;
  } = {},
): DashboardContributor {
  const usage = createUsageService(db);
  return {
    id: 'agents',
    async collect(q) {
      const approvals = await db<
        { id: Id; runId: Id; kind: 'tool' | 'request'; tool: string | null; input: unknown; title: string; detail: string; createdAt: string; agentName: string; projectId: Id | null }[]
      >`
        SELECT ap.id, ap.run_id, ap.kind, ap.tool, ap.input, ap.title, ap.detail, ap.created_at, a.name AS agent_name, r.context ->> 'projectId' AS project_id
        FROM agent_approvals ap JOIN agents a ON a.id = ap.agent_id JOIN agent_runs r ON r.id = ap.run_id
        WHERE ap.org_id = ${q.orgId} AND ap.status = 'pending' AND ap.acting_user_id = ${q.userId}
        ORDER BY ap.created_at DESC LIMIT 50`;
      const decisions: DashboardDecision[] = approvals.map((a) => ({
        key: `tool_approval:${a.id}`,
        kind: 'tool_approval',
        title: a.title,
        ...(a.detail ? { detail: a.detail.slice(0, 300) } : {}),
        link: `/agents/runs/${a.runId}`,
        createdAt: a.createdAt,
        projectId: a.projectId,
        // risk chips + hold-to-confirm on the Dashboard / Inbox, the same as the chat card (idea F2)
        ref: { approvalId: a.id, runId: a.runId, ...riskToRef(approvalRisk(a)) },
        from: a.agentName,
      }));
      // the agent proposes new instructions for itself: its owner decides (learning.ts)
      const locale = q.locale ?? 'en';
      if (extra.proposals) decisions.push(...(await extra.proposals(q.orgId, q.userId, locale)));
      // F7: runs paused at 95 % of the person's limit · F12: agent chains waiting for them
      if (extra.limitPauses) decisions.push(...(await extra.limitPauses(q.orgId, q.userId, locale)));
      if (extra.chainBrakes) decisions.push(...(await extra.chainBrakes(q.orgId, q.userId, locale)));
      if (extra.flowBudgets) decisions.push(...(await extra.flowBudgets(q.orgId, q.userId, locale)));
      // PLQ-438: "Plan first" plans waiting for the person behind the run (D35)
      if (extra.plans) decisions.push(...(await extra.plans(q.orgId, q.userId, locale)));

      const busy = await db<{ id: Id; name: string; status: 'working' | 'blocked'; statusRunId: Id | null }[]>`
        SELECT id, name, status, status_run_id FROM agents
        WHERE org_id = ${q.orgId} AND archived_at IS NULL AND status IN ('working', 'blocked')
        ORDER BY status = 'blocked' DESC, last_run_at DESC NULLS LAST LIMIT 30`;

      // PLQ-607 (D11, PLQ-604 c1): runs of tasks, workflows and automations show that they ended;
      // the result (or error) snippet only to the run's participants
      const finished = await db<{ id: Id; status: string; result: string | null; error: string | null; finishedAt: string; agentName: string; projectId: Id | null; mine: boolean }[]>`
        SELECT r.id, r.status, left(r.result, 200) AS result, left(r.error, 200) AS error, r.finished_at, a.name AS agent_name, r.context ->> 'projectId' AS project_id,
               (r.acting_user_id = ${q.userId} OR r.executor_user_id IS NOT DISTINCT FROM ${q.userId}::uuid) AS mine
        FROM agent_runs r JOIN agents a ON a.id = r.agent_id
        WHERE r.org_id = ${q.orgId} AND r.finished_at > now() - interval '3 days' AND NOT (r.context ? 'ownerCommand')
          AND (r.acting_user_id = ${q.userId} OR r.executor_user_id = ${q.userId}
               OR r.context ? 'workflowRunId' OR r.context ? 'automationId' OR r.context ? 'taskId')
          ${q.projectId ? db`AND r.context ->> 'projectId' = ${q.projectId}` : db``}
        ORDER BY r.finished_at DESC LIMIT 20`;
      const activity: DashboardActivityItem[] = finished.map((r) => ({
        key: `agent_run:${r.id}`,
        kind: 'agent_finished',
        title: renderServerMessage(
          locale,
          r.status === 'succeeded'
            ? sm('card.agentFinished', { agent: r.agentName })
            : r.status === 'cancelled'
              ? sm('card.agentStopped', { agent: r.agentName })
              : sm('card.agentError', { agent: r.agentName }),
        ),
        ...(r.mine && (r.status === 'succeeded' ? r.result : r.error) ? { detail: (r.status === 'succeeded' ? r.result : r.error)! } : {}),
        link: `/agents/runs/${r.id}`,
        at: r.finishedAt,
        status: r.status === 'succeeded' ? 'succeeded' : r.status === 'cancelled' ? 'cancelled' : 'failed',
        projectId: r.projectId,
      }));

      const usageCounters = await usage.dashboard({ orgId: q.orgId, userId: q.userId, isAdmin: roleAtLeast(q.role, 'admin') });
      // PLQ-430: tool calls allowed without asking the viewer today (rules + autonomy levels)
      const autoDecided = extra.autoDecided ? await extra.autoDecided(q.orgId, q.userId).catch(() => null) : null;
      const agentDecisions = extra.agentDecisions ? await extra.agentDecisions(q.orgId, q.userId).catch(() => null) : null;

      return {
        decisions,
        activity,
        counters: {
          usage: usageCounters,
          ...(extra.autoDecided ? { autoDecided } : {}),
          ...(extra.agentDecisions ? { agentDecisions } : {}),
          agents: {
            working: busy.filter((b) => b.status === 'working').length,
            blocked: busy.filter((b) => b.status === 'blocked').length,
            items: busy.map((b) => ({ id: b.id, name: b.name, status: b.status, runId: b.statusRunId })),
          },
        },
      };
    },
  };
}
