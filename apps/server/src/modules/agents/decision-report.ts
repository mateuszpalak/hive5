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

const INBOX_DAYS = 14;
const INBOX_ROWS = 500;
export const AGENT_DECISIONS_LINK_HASH = '#agent-decisions';

type Viewer = { userId: Id; role: OrgRole | null };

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

async function isAddressee(d: Pick<AgentDecision, 'principalId' | 'channelId'>, userId: Id, members: (channelId: Id) => Promise<Set<Id>>): Promise<boolean> {
  if (d.principalId === userId) return true;
  return d.channelId ? (await members(d.channelId)).has(userId) : false;
}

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

  async function flowDecisions(orgId: Id, flowId: Id, viewer: Viewer): Promise<{ decisions: AgentDecision[]; actionable: Id[] }> {
    const all = await listDecisions(db, { orgId, flowId });
    const runs = await repo.getRuns(db, [...new Set(all.map((d) => d.runId))]);
    const readable = new Set((await access.filter(viewer.userId, runs, viewer.role)).map((r) => r.id));
    const decisions = all.filter((d) => readable.has(d.runId));
    if (!decisions.length) throw notFound(sm('agentDecisionNotFound'));
    return { decisions, actionable: await actionable(decisions, viewer) };
  }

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

  async function counter(orgId: Id, userId: Id): Promise<{ unreviewed: number; today: number; latestRunId: Id | null }> {
    const [row] = await db<{ unreviewed: number; today: number; latestRunId: Id | null }[]>`
      SELECT count(*) FILTER (WHERE status = 'decided')::int AS unreviewed,
             count(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS today,
             (array_agg(run_id ORDER BY created_at DESC) FILTER (WHERE status = 'decided'))[1] AS latest_run_id
      FROM agent_run_decisions
      WHERE org_id = ${orgId} AND principal_id = ${userId} AND created_at > now() - make_interval(days => ${INBOX_DAYS})`;
    return { unreviewed: row?.unreviewed ?? 0, today: row?.today ?? 0, latestRunId: row?.latestRunId ?? null };
  }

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

  function listen(): void {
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
    ctx.bus.on('agent.flow_budget.changed', ({ flow }) => {
      if (flow.status !== 'parked') return;
      safely('budget park report', reportOnce(`budget:${flow.flowId}:${flow.stop?.at ?? ''}`, { orgId: flow.orgId, flowId: flow.flowId, reason: 'parked' }));
    });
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

export function flowLink(input: { flowId: Id; runId: Id; workflowRunId: Id | null }): string {
  if (input.flowId === input.runId || !input.workflowRunId) return `/agents/runs/${input.runId}`;
  return `/dashboard?tab=inbox&filter=agent_decisions&item=${encodeURIComponent(inboxConversationId.agentDecisionFlow(input.flowId))}`;
}
