import { randomUUID } from 'node:crypto';
import {
  INBOX_KIND_TAGS,
  chosenOption,
  inboxConversationId,
  roleAtLeast,
  type AgentDecision,
  type AgentDecisionStatus,
  type AgentRunDetails,
  type Id,
  type InboxContributor,
  type InboxItem,
  type OrgRole,
  type ServerMessage,
} from '@hive/contracts';
import { forbidden, HttpError, notFound, renderServerMessage, sm, type ModuleContext } from '../../sdk.ts';
import { createRunAccess, runChannelId, type RunAccess } from './access.ts';
import { decisionAudience, getDecision, getRunLongFlow, listDecisions, listRecentDecisions } from './decide-and-report.ts';
import * as repo from './repo.ts';

/**
 * PLQ-561 PR 3 (D57, D15, D11): how agent decisions of "Decide and report" runs reach people.
 *
 * - **Who sees them:** the person the decision is reported to (the run's acting user) and the
 *   people who could have answered the question (the members of the run's conversation), and only
 *   while they may read the run's content (`access.ts`): a DM's decisions never reach an admin who
 *   is not in it (D11). Admins who may read the run see the list on the run page and may act on it.
 * - **Inbox:** one item per flow (`flow:<flowId>`), kind `agent_decision`, under "Agent decisions"
 *   and "Agent activity", never under "Needs a decision" (nothing waits). Its time is the newest
 *   decision, so the item comes back unread when the agent decides again (`dashboard_inbox_state`).
 * - **"OK, keep it":** `decided` → `confirmed`, app session only, idempotent. "Change to…" is PR 4.
 * - **Notice Island:** one notification when a flow ends or parks with decisions nobody reviewed
 *   ("N decisions to review"); kind `agent`, so it never plays the decision sound.
 */

/** how far back the Inbox looks (older flows were reviewed or are no longer interesting) */
const INBOX_DAYS = 14;
/** at most this many decision rows per Inbox read (one person; grouped by flow afterwards) */
const INBOX_ROWS = 500;
/** the link fragment the web recognises as "agent decisions to review" (Notice Island) */
export const AGENT_DECISIONS_LINK_HASH = '#agent-decisions';

type Viewer = { userId: Id; role: OrgRole | null };

/** Members of conversations, cached per call (one `getChannelUserIds` per channel). */
function channelMembers(ctx: Pick<ModuleContext, 'services'>): (channelId: Id) => Promise<Set<Id>> {
  const cache = new Map<Id, Promise<Set<Id>>>();
  return (channelId) => {
    let p = cache.get(channelId);
    if (!p) {
      const chat = ctx.services.optional('chat');
      p = chat
        ? chat
            .getChannelUserIds(channelId)
            .then((ids) => new Set(ids))
            .catch(() => new Set<Id>())
        : Promise.resolve(new Set<Id>());
      cache.set(channelId, p);
    }
    return p;
  };
}

/** Is the viewer one of the people a decision is reported to (the principal or a conversation member)? */
async function isAddressee(d: Pick<AgentDecision, 'principalId' | 'channelId'>, userId: Id, members: (channelId: Id) => Promise<Set<Id>>): Promise<boolean> {
  if (d.principalId === userId) return true;
  return d.channelId ? (await members(d.channelId)).has(userId) : false;
}

/**
 * May the viewer keep or change this decision? They must be able to read the run's content (D11:
 * never someone else's DM, admins included) and be an addressee, or an admin.
 */
export async function canActOnDecision(
  input: { decision: Pick<AgentDecision, 'principalId' | 'channelId'>; run: AgentRunDetails; viewer: Viewer },
  deps: { access: RunAccess; members: (channelId: Id) => Promise<Set<Id>> },
): Promise<boolean> {
  const { viewer } = input;
  if (!viewer.role) return false;
  if (!(await deps.access.canRead(viewer.userId, input.run, viewer.role))) return false;
  return roleAtLeast(viewer.role, 'admin') || isAddressee(input.decision, viewer.userId, deps.members);
}

export function createDecisionReport(ctx: ModuleContext) {
  const { db } = ctx;
  const access = createRunAccess(ctx);

  /** the decisions of the given runs the viewer may act on (ids) */
  async function actionable(decisions: AgentDecision[], viewer: Viewer): Promise<Id[]> {
    const runs = new Map((await repo.getRuns(db, [...new Set(decisions.map((d) => d.runId))])).map((r) => [r.id, r]));
    const members = channelMembers(ctx);
    const ok = await Promise.all(
      decisions.map(async (d) => {
        const run = runs.get(d.runId);
        return run ? canActOnDecision({ decision: d, run, viewer }, { access, members }) : false;
      }),
    );
    return decisions.filter((_, i) => ok[i]).map((d) => d.id);
  }

  /**
   * The flow's decisions the viewer may see (runs whose content they may read), oldest first.
   * A flow nobody shows them is "not found", like a run they may not read.
   */
  async function flowDecisions(orgId: Id, flowId: Id, viewer: Viewer): Promise<{ decisions: AgentDecision[]; actionable: Id[] }> {
    const all = await listDecisions(db, { orgId, flowId });
    const runs = await repo.getRuns(db, [...new Set(all.map((d) => d.runId))]);
    const readable = new Set((await access.filter(viewer.userId, runs, viewer.role)).map((r) => r.id));
    const decisions = all.filter((d) => readable.has(d.runId));
    if (!decisions.length) throw notFound(sm('agentDecisionNotFound'));
    return { decisions, actionable: await actionable(decisions, viewer) };
  }

  /**
   * "OK, keep it": `decided` → `confirmed`. App session only (like plan approval, D35). Idempotent:
   * an already confirmed decision is returned as it is, without a second event. A decision someone
   * changed in the meantime (change requested, revision, superseded) answers 409.
   */
  async function confirm(input: { id: Id; orgId: Id; user: { id: Id; client: string }; role: OrgRole }): Promise<AgentDecision> {
    const decision = await getDecision(db, input.id);
    const run = decision && decision.orgId === input.orgId ? await repo.getRun(db, decision.runId) : null;
    const viewer = { userId: input.user.id, role: input.role };
    if (!decision || !run || !(await access.canRead(viewer.userId, run, viewer.role))) throw notFound(sm('agentDecisionNotFound'));
    if (input.user.client === 'api') throw forbidden(sm('agentDecisionAppOnly'));
    if (!(await canActOnDecision({ decision, run, viewer }, { access, members: channelMembers(ctx) }))) throw forbidden(sm('agentDecisionNotYours'));
    const [row] = await db<{ id: Id }[]>`
      UPDATE agent_run_decisions SET status = 'confirmed', updated_at = now()
      WHERE id = ${decision.id} AND status = 'decided'
      RETURNING id`;
    const now = (await getDecision(db, decision.id))!;
    if (!row) {
      if (now.status === 'confirmed') return now;
      throw new HttpError(409, 'decision_already_changed', sm('agentDecisionAlreadyChanged'));
    }
    await ctx.bus.emit('agent.decision.changed', { decision: now, previousStatus: 'decided' satisfies AgentDecisionStatus }, { audience: decisionAudience(now) });
    return now;
  }

  /** Inbox: one item per flow with decisions reported to the viewer (principal or conversation member). */
  const inbox: InboxContributor = {
    id: 'agents.decisions',
    async collect(q) {
      const decisions = await listRecentDecisions(db, { orgId: q.orgId, userId: q.userId, days: INBOX_DAYS, limit: INBOX_ROWS });
      if (!decisions.length) return [];
      const members = channelMembers(ctx);
      const addressed = (await Promise.all(decisions.map(async (d) => ((await isAddressee(d, q.userId, members)) ? d : null)))).filter((d): d is AgentDecision => d !== null);
      const runs = await repo.getRuns(db, [...new Set(addressed.map((d) => d.runId))]);
      const readable = new Map((await access.filter(q.userId, runs, q.role)).map((r) => [r.id, r]));
      const byFlow = new Map<Id, { decisions: AgentDecision[]; run: AgentRunDetails }>();
      for (const d of addressed) {
        const run = readable.get(d.runId);
        if (!run) continue;
        const g = byFlow.get(d.flowId);
        if (g) g.decisions.push(d);
        else byFlow.set(d.flowId, { decisions: [d], run });
      }
      const locale = q.locale ?? 'en';
      const t = (m: ServerMessage) => renderServerMessage(locale, m);
      const items: InboxItem[] = [];
      for (const [flowId, g] of byFlow) {
        // newest first (the query order): the newest decision names the item and gives its time
        const latest = g.decisions[0]!;
        const projectId = typeof g.run.context?.['projectId'] === 'string' ? g.run.context['projectId'] : null;
        if (q.projectId && projectId && projectId !== q.projectId) continue;
        const unreviewed = g.decisions.filter((d) => d.status === 'decided').length;
        const conversationId = inboxConversationId.agentDecisionFlow(flowId);
        const chosen = chosenOption(latest);
        const channelId = runChannelId(g.run);
        items.push({
          id: conversationId,
          conversationId,
          kind: 'agent_decision',
          tags: [...INBOX_KIND_TAGS.agent_decision],
          title: t(sm('card.agentDecisions', { agent: latest.agentName, count: g.decisions.length })),
          preview: chosen ? `${latest.question} → ${chosen.label}` : latest.question,
          link: flowLink({ flowId, runId: latest.runId, workflowRunId: latest.workflowRunId }),
          at: latest.createdAt,
          unread: unreviewed > 0,
          needsAction: false,
          projectId,
          channelId,
          from: { kind: 'agent', id: latest.agentId, name: latest.agentName },
          reply: { kind: 'none' },
          ref: { flowId, runId: latest.runId, count: String(g.decisions.length), unreviewed: String(unreviewed) },
        });
      }
      return items;
    },
  };

  /** Dashboard counter: decisions reported to the viewer that nobody reviewed, and today's. */
  async function counter(orgId: Id, userId: Id): Promise<{ unreviewed: number; today: number; latestRunId: Id | null }> {
    const [row] = await db<{ unreviewed: number; today: number; latestRunId: Id | null }[]>`
      SELECT count(*) FILTER (WHERE status = 'decided')::int AS unreviewed,
             count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS today,
             (array_agg(run_id ORDER BY created_at DESC) FILTER (WHERE status = 'decided'))[1] AS latest_run_id
      FROM agent_run_decisions
      WHERE org_id = ${orgId} AND principal_id = ${userId} AND created_at > now() - make_interval(days => ${INBOX_DAYS})`;
    return { unreviewed: row?.unreviewed ?? 0, today: row?.today ?? 0, latestRunId: row?.latestRunId ?? null };
  }

  // ---- Notice Island: "N decisions to review" when a flow ends or parks ---------------------

  /**
   * flow ends / parks already reported (a workflow run is updated more than once after its end).
   * Only a report that told someone counts: a run that ends before its decisions are listed stays
   * reportable.
   */
  const reported = new Set<string>();
  async function reportOnce(key: string, input: Parameters<typeof reportFlow>[0]): Promise<void> {
    if (reported.has(key)) return;
    reported.add(key);
    const told = await reportFlow(input).catch((err: unknown) => {
      reported.delete(key);
      throw err;
    });
    if (!told) reported.delete(key);
    if (reported.size > 2000) reported.delete(reported.values().next().value!);
  }

  /**
   * Tell each person decisions of the flow were reported to how many they have not reviewed yet.
   * Kind `agent`: a plain notice in the Notice Island (never sticky, no decision sound).
   */
  async function reportFlow(input: { orgId: Id; flowId: Id; reason: 'ended' | 'parked' }): Promise<number> {
    const rows = await db<{ principalId: Id; n: number; agentName: string; runId: Id; workflowRunId: Id | null }[]>`
      SELECT d.principal_id, count(*)::int AS n,
             (array_agg(a.name ORDER BY d.created_at DESC))[1] AS agent_name,
             (array_agg(d.run_id ORDER BY d.created_at DESC))[1] AS run_id,
             (array_agg(d.workflow_run_id ORDER BY d.created_at DESC))[1] AS workflow_run_id
      FROM agent_run_decisions d JOIN agents a ON a.id = d.agent_id
      WHERE d.org_id = ${input.orgId} AND d.flow_id = ${input.flowId} AND d.status = 'decided'
      GROUP BY d.principal_id`;
    for (const r of rows) {
      const locale = await ctx.identity.localeOf(r.principalId);
      const title = input.reason === 'ended' ? sm('notify.agentDecisionsEnded', { agent: r.agentName, count: r.n }) : sm('notify.agentDecisionsParked', { agent: r.agentName, count: r.n });
      await ctx.bus.emit(
        'notification',
        {
          notification: {
            id: randomUUID(),
            kind: 'agent',
            title: renderServerMessage(locale, title),
            body: renderServerMessage(locale, sm('notify.agentDecisionsBody')),
            link: `${flowLink({ flowId: input.flowId, runId: r.runId, workflowRunId: r.workflowRunId })}${AGENT_DECISIONS_LINK_HASH}`,
            createdAt: new Date().toISOString(),
          },
        },
        { audience: { users: [r.principalId] } },
      );
    }
    return rows.length;
  }

  const safely = (what: string, p: Promise<unknown>) => void p.catch((err: unknown) => ctx.log.warn({ err }, `agent decisions: ${what} failed`));

  /** wire the flow ends and parks to `reportFlow` (called once from `register`) */
  function listen(): void {
    // a single decide-and-report run is its own flow: it ends with the run
    ctx.bus.on('agent.run.finished', ({ runId, status }) => {
      if (status === 'blocked') return;
      safely(
        'run end report',
        (async () => {
          const flow = await getRunLongFlow(db, runId);
          if (!flow || flow.flowId !== runId) return;
          await reportOnce(`end:${flow.flowId}`, { orgId: flow.orgId, flowId: flow.flowId, reason: 'ended' });
        })(),
      );
    });
    // a workflow flow ends with its workflow run (its steps are agent runs of the same flow)
    ctx.bus.on('workflow.run.updated', ({ run }) => {
      if (run.status !== 'succeeded' && run.status !== 'failed' && run.status !== 'cancelled') return;
      safely(
        'workflow end report',
        (async () => {
          const [has] = await db<{ one: number }[]>`SELECT 1 AS one FROM agent_run_long_flow WHERE org_id = ${run.orgId} AND flow_id = ${run.id} LIMIT 1`;
          if (!has) return;
          await reportOnce(`end:${run.id}`, { orgId: run.orgId, flowId: run.id, reason: 'ended' });
        })(),
      );
    });
    // the flow budget (PLQ-561 PR 7) parks the flow: the decisions so far are worth a look now
    ctx.bus.on('agent.flow_budget.changed', ({ flow }) => {
      if (flow.status !== 'parked') return;
      safely('budget park report', reportOnce(`budget:${flow.flowId}:${flow.stop?.at ?? ''}`, { orgId: flow.orgId, flowId: flow.flowId, reason: 'parked' }));
    });
    // the 95 % pause (D19) parks the flow: the decisions so far are worth a look now
    ctx.bus.on('agent.limit_pause.changed', ({ pause }) => {
      if (pause.status !== 'pending') return;
      safely(
        'park report',
        (async () => {
          const flow = await getRunLongFlow(db, pause.runId);
          if (!flow) return;
          await reportOnce(`park:${pause.id}`, { orgId: flow.orgId, flowId: flow.flowId, reason: 'parked' });
        })(),
      );
    });
  }

  return { flowDecisions, actionable, confirm, inbox, counter, reportFlow, listen };
}

export type DecisionReport = ReturnType<typeof createDecisionReport>;

/** where a flow's decisions are listed: the run page of a single run, the Inbox item of a workflow flow */
export function flowLink(input: { flowId: Id; runId: Id; workflowRunId: Id | null }): string {
  if (input.flowId === input.runId || !input.workflowRunId) return `/agents/runs/${input.runId}`;
  return `/dashboard?tab=inbox&filter=agent_decisions&item=${encodeURIComponent(inboxConversationId.agentDecisionFlow(input.flowId))}`;
}
