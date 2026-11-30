import type { DashboardDecision, Id, PlanFirstChannelSetting, RunPlan, RunPlanSource, RunPlanStatus } from '@hive/contracts';
import { renderServerMessage, sm, type Queryable, type ServerLocale, type ServerMessage } from '../../sdk.ts';

/**
 * PLQ-433 "Plan first" (D35): the plans of plan-first runs (`agent_run_plans`, migration 235)
 * and the conversations' defaults (`agent_plan_first_channels`). The run manager stores a plan
 * when the agent hands it over and parks the run; people decide it from the card in the
 * conversation, the run page or the Notice Island (routes in plan-routes.ts).
 */

interface PlanRow {
  id: Id;
  runId: Id;
  orgId: Id;
  agentId: Id;
  actingUserId: Id;
  version: number;
  markdown: string;
  source: RunPlanSource;
  status: RunPlanStatus;
  feedback: string | null;
  decidedBy: Id | null;
  decidedAt: string | null;
  createdAt: string;
  agentName: string;
  deciderName: string | null;
  context: Record<string, unknown>;
  prompt: string;
}

const SELECT = (db: Queryable) => db`
  SELECT p.*, a.name AS agent_name, coalesce(nullif(u.name, ''), u.email) AS decider_name, r.context, r.prompt
  FROM agent_run_plans p
  JOIN agents a ON a.id = p.agent_id
  JOIN agent_runs r ON r.id = p.run_id
  LEFT JOIN users u ON u.id = p.decided_by`;

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const iso = (v: string | null): string | null => (v ? new Date(v).toISOString() : null);

function planView(row: PlanRow): RunPlan {
  const c = row.context ?? {};
  const channelId = str(c['channelId']);
  return {
    id: row.id,
    runId: row.runId,
    orgId: row.orgId,
    agentId: row.agentId,
    agentName: row.agentName,
    actingUserId: row.actingUserId,
    version: Number(row.version),
    markdown: row.markdown,
    source: row.source,
    status: row.status,
    feedback: row.feedback,
    decidedBy: row.decidedBy ? { id: row.decidedBy, name: row.deciderName ?? 'someone outside the team' } : null,
    decidedAt: iso(row.decidedAt),
    createdAt: new Date(row.createdAt).toISOString(),
    title: str(c['runTitle']) ?? row.prompt.replace(/\s+/g, ' ').slice(0, 160),
    chat: channelId ? { channelId, threadId: str(c['threadId']), triggerMessageId: str(c['chatMessageId']), conversationId: str(c['conversationId']) } : null,
  };
}

/** A new version of the run's plan. A still-pending one (the agent handed over twice) is replaced. */
export async function createPlan(db: Queryable, input: { runId: Id; orgId: Id; agentId: Id; actingUserId: Id; markdown: string; source: RunPlanSource }): Promise<RunPlan> {
  await db`UPDATE agent_run_plans SET status = 'revision_requested', decided_at = now() WHERE run_id = ${input.runId} AND status = 'pending'`;
  const [row] = await db<{ id: Id }[]>`
    INSERT INTO agent_run_plans (run_id, org_id, agent_id, acting_user_id, version, markdown, source)
    VALUES (${input.runId}, ${input.orgId}, ${input.agentId}, ${input.actingUserId},
            (SELECT coalesce(max(version), 0) + 1 FROM agent_run_plans WHERE run_id = ${input.runId}), ${input.markdown}, ${input.source})
    RETURNING id`;
  return (await getPlan(db, row!.id))!;
}

export async function getPlan(db: Queryable, id: Id): Promise<RunPlan | null> {
  const [row] = await db<PlanRow[]>`${SELECT(db)} WHERE p.id = ${id}`;
  return row ? planView(row) : null;
}

export async function pendingPlanOf(db: Queryable, runId: Id): Promise<RunPlan | null> {
  const [row] = await db<PlanRow[]>`${SELECT(db)} WHERE p.run_id = ${runId} AND p.status = 'pending' LIMIT 1`;
  return row ? planView(row) : null;
}

/** every version of the run's plan, oldest first (the run page shows the history) */
export async function listRunPlans(db: Queryable, runId: Id): Promise<RunPlan[]> {
  const rows = await db<PlanRow[]>`${SELECT(db)} WHERE p.run_id = ${runId} ORDER BY p.version`;
  return rows.map(planView);
}

export async function listChannelPlans(db: Queryable, orgId: Id, channelId: Id): Promise<RunPlan[]> {
  const rows = await db<PlanRow[]>`
    ${SELECT(db)} WHERE p.org_id = ${orgId} AND r.context ->> 'channelId' = ${channelId}
    ORDER BY p.created_at DESC LIMIT 50`;
  return rows.map(planView);
}

/** Move a pending plan to `status`; null when it was decided meanwhile (or is not pending). */
export async function settlePlan(db: Queryable, id: Id, status: Exclude<RunPlanStatus, 'pending'>, input: { by: Id | null; feedback?: string | null }): Promise<RunPlan | null> {
  const [row] = await db<{ id: Id }[]>`
    UPDATE agent_run_plans SET status = ${status}, decided_by = ${input.by}, decided_at = now(), feedback = ${input.feedback ?? null}
    WHERE id = ${id} AND status = 'pending' RETURNING id`;
  return row ? getPlan(db, row.id) : null;
}

/** back to waiting (a continuation could not start) */
export async function reopenPlan(db: Queryable, id: Id): Promise<void> {
  await db`UPDATE agent_run_plans SET status = 'pending', decided_by = NULL, decided_at = NULL, feedback = NULL WHERE id = ${id}`;
}

/** Run ids waiting on a plan: kept alive across a restart (they have no session to lose). */
export async function planWaitingRunIds(db: Queryable): Promise<Id[]> {
  const rows = await db<{ runId: Id }[]>`SELECT run_id FROM agent_run_plans WHERE status = 'pending'`;
  return rows.map((r) => r.runId);
}

/** where the card is: the conversation of a chat run, else the run page */
export function planLink(p: Pick<RunPlan, 'chat' | 'runId'>): string {
  if (!p.chat) return `/agents/runs/${p.runId}`;
  return p.chat.conversationId ? `/chat/${p.chat.channelId}?c=${p.chat.conversationId}` : `/chat/${p.chat.channelId}`;
}

/** the notification's link: the card's place + `plan=<id>` (the Notice Island shows the card from it) */
export function planNoticeLink(p: Pick<RunPlan, 'chat' | 'runId' | 'id'>): string {
  const base = planLink(p);
  return `${base}${base.includes('?') ? '&' : '?'}plan=${p.id}`;
}

/** title of the plan's Dashboard / Inbox row */
export function planDecisionTitle(p: Pick<RunPlan, 'agentName' | 'version'>): ServerMessage {
  return p.version > 1 ? sm('card.planToApproveVersion', { agent: p.agentName, version: p.version }) : sm('card.planToApprove', { agent: p.agentName });
}

/**
 * PLQ-438: the Dashboard / Inbox (and so mod+J) list plans waiting for the person behind the run. Admins may
 * decide other people's plans too (D35), but those wait for their own person, not on the admin's
 * dashboard (the same rule as tool approvals).
 */
export async function planDecisions(db: Queryable, orgId: Id, userId: Id, locale: ServerLocale = 'en'): Promise<DashboardDecision[]> {
  const rows = await db<PlanRow[]>`
    ${SELECT(db)} WHERE p.org_id = ${orgId} AND p.status = 'pending' AND p.acting_user_id = ${userId}
    ORDER BY p.created_at DESC LIMIT 20`;
  return rows.map((r) => {
    const p = planView(r);
    return {
      key: `plan:${p.id}`,
      kind: 'plan' as const,
      title: renderServerMessage(locale, planDecisionTitle(p)),
      detail: p.title,
      link: planLink(p),
      createdAt: p.createdAt,
      projectId: str(r.context?.['projectId']),
      ref: { planId: p.id, runId: p.runId, agentId: p.agentId, version: String(p.version) },
      from: p.agentName,
    };
  });
}

// ---- conversation defaults -------------------------------------------------------------------------

export async function channelPlanFirst(db: Queryable, orgId: Id, channelId: Id): Promise<PlanFirstChannelSetting> {
  const [row] = await db<{ planFirst: boolean; updatedBy: Id | null; updatedByName: string | null; updatedAt: string }[]>`
    SELECT c.plan_first, c.updated_by, coalesce(nullif(u.name, ''), u.email) AS updated_by_name, c.updated_at
    FROM agent_plan_first_channels c LEFT JOIN users u ON u.id = c.updated_by
    WHERE c.org_id = ${orgId} AND c.channel_id = ${channelId}`;
  if (!row) return { channelId, planFirst: false, updatedBy: null, updatedAt: null };
  return {
    channelId,
    planFirst: row.planFirst,
    updatedBy: row.updatedBy ? { id: row.updatedBy, name: row.updatedByName ?? '' } : null,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export async function setChannelPlanFirst(db: Queryable, input: { orgId: Id; channelId: Id; planFirst: boolean; by: Id }): Promise<PlanFirstChannelSetting> {
  await db`
    INSERT INTO agent_plan_first_channels (org_id, channel_id, plan_first, updated_by, updated_at)
    VALUES (${input.orgId}, ${input.channelId}, ${input.planFirst}, ${input.by}, now())
    ON CONFLICT (org_id, channel_id) DO UPDATE SET plan_first = EXCLUDED.plan_first, updated_by = EXCLUDED.updated_by, updated_at = now()`;
  return channelPlanFirst(db, input.orgId, input.channelId);
}
