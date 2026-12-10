import type { DashboardDecision, FlowBudgetStop, Id, LimitPause, LimitPauseReason, LimitPauseStatus, LimitPauseWindow } from '@hive/contracts';
import type { Queryable, ServerLocale, ServerMessage } from '../../sdk.ts';
import { renderServerMessage, sm } from '../../sdk.ts';

export interface PauseRow {
  id: Id;
  runId: Id;
  orgId: Id;
  agentId: Id;
  payerId: Id;
  actingUserId: Id;
  reason: LimitPauseReason | null;
  flowId: Id | null;
  flowStop: FlowBudgetStop | null;
  windowId: string;
  windowLabel: string;
  usedPercent: string | number;
  resetsAt: string | null;
  status: LimitPauseStatus;
  resumeAt: string | null;
  handoffId: Id | null;
  decidedBy: Id | null;
  decidedAt: string | null;
  createdAt: string;
  agentName: string;
  payerName: string | null;
  context: Record<string, unknown>;
  prompt: string;
}

export const AFTER_RESET_MS = 60_000;
export const UNKNOWN_RESET_MS = 60 * 60_000;

export function flowPauseWindow(stop: FlowBudgetStop): LimitPauseWindow {
  const window = stop.hits.find((h) => h.limit === 'window');
  return { id: 'flow_budget', label: 'Flow budget', usedPercent: window ? Math.min(999, window.used) : 0, resetsAt: null };
}

export const OPEN_PAUSE_STATUSES: readonly LimitPauseStatus[] = ['pending', 'scheduled'];

const SELECT = (db: Queryable) => db`
  SELECT p.*, a.name AS agent_name, coalesce(nullif(u.name, ''), u.email) AS payer_name, r.context, r.prompt
  FROM agent_run_pauses p
  JOIN agents a ON a.id = p.agent_id
  JOIN agent_runs r ON r.id = p.run_id
  LEFT JOIN users u ON u.id = p.payer_id`;

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

export function pauseView(row: PauseRow): LimitPause {
  const c = row.context ?? {};
  const channelId = str(c['channelId']);
  const title = str(c['runTitle']) ?? row.prompt.replace(/\s+/g, ' ').slice(0, 160);
  return {
    id: row.id,
    runId: row.runId,
    agentId: row.agentId,
    agentName: row.agentName,
    orgId: row.orgId,
    payerId: row.payerId,
    payerName: row.payerName,
    actingUserId: row.actingUserId,
    reason: row.reason === 'restart' || row.reason === 'flow_budget' ? row.reason : 'limit',
    ...(row.reason === 'flow_budget' && row.flowId && row.flowStop ? { flowBudget: { flowId: row.flowId, stop: row.flowStop } } : {}),
    windowId: row.windowId,
    windowLabel: row.windowLabel,
    usedPercent: Math.round(Number(row.usedPercent)),
    resetsAt: row.resetsAt ? new Date(row.resetsAt).toISOString() : null,
    status: row.status,
    resumeAt: row.resumeAt ? new Date(row.resumeAt).toISOString() : null,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    title,
    chat: channelId ? { channelId, threadId: str(c['threadId']), triggerMessageId: str(c['chatMessageId']), conversationId: str(c['conversationId']) } : null,
  };
}

export async function createPause(
  db: Queryable,
  input: { runId: Id; orgId: Id; agentId: Id; payerId: Id; actingUserId: Id; window: LimitPauseWindow; reason?: LimitPauseReason; flow?: { flowId: Id; stop: FlowBudgetStop } | null },
): Promise<LimitPause> {
  const [row] = await db<{ id: Id }[]>`
    INSERT INTO agent_run_pauses (run_id, org_id, agent_id, payer_id, acting_user_id, window_id, window_label, used_percent, resets_at, reason, flow_id, flow_stop)
    VALUES (${input.runId}, ${input.orgId}, ${input.agentId}, ${input.payerId}, ${input.actingUserId}, ${input.window.id}, ${input.window.label},
            ${input.window.usedPercent}, ${input.window.resetsAt}, ${input.reason ?? 'limit'}, ${input.flow?.flowId ?? null},
            ${input.flow ? db.json(input.flow.stop as never) : null})
    ON CONFLICT (run_id) WHERE status IN ('pending', 'scheduled') DO UPDATE SET used_percent = EXCLUDED.used_percent, resets_at = EXCLUDED.resets_at
    RETURNING id`;
  return (await getPause(db, row!.id))!;
}

export async function getPause(db: Queryable, id: Id): Promise<LimitPause | null> {
  const [row] = await db<PauseRow[]>`${SELECT(db)} WHERE p.id = ${id}`;
  return row ? pauseView(row) : null;
}

export async function openPauseOf(db: Queryable, runId: Id): Promise<LimitPause | null> {
  const [row] = await db<PauseRow[]>`${SELECT(db)} WHERE p.run_id = ${runId} AND p.status IN ('pending', 'scheduled') LIMIT 1`;
  return row ? pauseView(row) : null;
}

export async function latestPauseOf(db: Queryable, runId: Id): Promise<LimitPause | null> {
  const [row] = await db<PauseRow[]>`${SELECT(db)} WHERE p.run_id = ${runId} ORDER BY p.created_at DESC LIMIT 1`;
  return row ? pauseView(row) : null;
}

export async function pausedRunIds(db: Queryable): Promise<Id[]> {
  const rows = await db<{ runId: Id }[]>`SELECT run_id FROM agent_run_pauses WHERE status IN ('pending', 'scheduled')`;
  return rows.map((r) => r.runId);
}

export async function listChannelPauses(db: Queryable, orgId: Id, channelId: Id): Promise<LimitPause[]> {
  const rows = await db<PauseRow[]>`
    ${SELECT(db)} WHERE p.org_id = ${orgId} AND r.context ->> 'channelId' = ${channelId}
    ORDER BY p.created_at DESC LIMIT 50`;
  return rows.map(pauseView);
}

export async function settlePause(
  db: Queryable,
  id: Id,
  status: LimitPauseStatus,
  input: { by: Id | null; resumeAt?: string | null; handoffId?: Id | null; from?: readonly LimitPauseStatus[] },
): Promise<LimitPause | null> {
  const from = input.from ?? OPEN_PAUSE_STATUSES;
  const [row] = await db<{ id: Id }[]>`
    UPDATE agent_run_pauses SET status = ${status}, decided_by = coalesce(${input.by}, decided_by), decided_at = now(),
      resume_at = ${input.resumeAt ?? null}, handoff_id = coalesce(${input.handoffId ?? null}, handoff_id)
    WHERE id = ${id} AND status = ANY(${from as LimitPauseStatus[]}::text[]) RETURNING id`;
  return row ? getPause(db, row.id) : null;
}

export async function duePauses(db: Queryable, now = new Date()): Promise<{ id: Id; runId: Id }[]> {
  return db<{ id: Id; runId: Id }[]>`
    SELECT id, run_id FROM agent_run_pauses WHERE status = 'scheduled' AND resume_at <= ${now.toISOString()} ORDER BY resume_at LIMIT 20`;
}

export async function reschedule(db: Queryable, id: Id, at: Date): Promise<void> {
  await db`UPDATE agent_run_pauses SET resume_at = ${at.toISOString()} WHERE id = ${id} AND status = 'scheduled'`;
}

export function pauseLink(p: Pick<LimitPause, 'chat' | 'runId'>): string {
  if (!p.chat) return `/agents/runs/${p.runId}`;
  return p.chat.conversationId ? `/chat/${p.chat.channelId}?c=${p.chat.conversationId}` : `/chat/${p.chat.channelId}`;
}

export function pauseNoticeLink(p: Pick<LimitPause, 'chat' | 'runId' | 'id'>): string {
  const base = pauseLink(p);
  return `${base}${base.includes('?') ? '&' : '?'}limitPause=${p.id}`;
}

export async function pauseDecisions(db: Queryable, orgId: Id, userId: Id, locale: ServerLocale = 'en'): Promise<DashboardDecision[]> {
  const rows = await db<PauseRow[]>`
    ${SELECT(db)} WHERE p.org_id = ${orgId} AND p.status = 'pending' AND p.reason <> 'flow_budget' AND (p.acting_user_id = ${userId} OR p.payer_id = ${userId})
    ORDER BY p.created_at DESC LIMIT 20`;
  return rows.map((r) => {
    const p = pauseView(r);
    return {
      key: `limit_pause:${p.id}`,
      kind: 'limit_pause' as const,
      title: renderServerMessage(locale, pauseTitleMessage(p)),
      detail: p.title,
      link: pauseLink(p),
      createdAt: p.createdAt,
      projectId: str(r.context?.['projectId']),
      ref: { pauseId: p.id, runId: p.runId, ...(p.resetsAt ? { resetsAt: p.resetsAt } : {}) },
      from: p.agentName,
    };
  });
}

export function pauseTitleMessage(p: Pick<LimitPause, 'agentName' | 'reason' | 'usedPercent'>): ServerMessage {
  if (p.reason === 'flow_budget') return sm('notify.flowBudgetReached', { agent: p.agentName });
  return p.reason === 'restart' ? sm('notify.interruptedByRestart', { agent: p.agentName }) : sm('notify.pausedAtLimit', { agent: p.agentName, percent: p.usedPercent });
}
