import { z } from 'zod';
import { approveAndFinishBodySchema, roleAtLeast, TOOL_APPROVAL_REFUSE_AFTER_MS, type ApproveAndFinishResponse, type Id, type RunToolRefusalsResponse, type ToolRefusal } from '@hive/contracts';
import { conflict, forbidden, HttpError, notFound, sm, type ModuleContext, type Queryable } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { approvalClock, type RefuseWhenUnanswered } from './approvals.ts';
import { getRunLongFlow } from './decide-and-report.ts';
import * as repo from './repo.ts';
import { followUpContext } from './reviews.ts';
import type { AgentApproval, AgentRunDetails } from './types.ts';

/**
 * PLQ-561 part 8 (D57 answer c): "refuse after 15 minutes and continue" for tool approvals.
 *
 * - A run whose long-flow settings say `refuse_after_15m` gets a timer on every **tool** approval
 *   that goes to a person. Nobody answered in 15 minutes → the approval is refused (`rejected`,
 *   decided by nobody), the agent is told nobody was available and looks for another way, and the
 *   refusal is recorded here (`agent_tool_refusals`) and reported (transcript, notification, the
 *   run page). The default `wait` changes nothing.
 * - **Stop rules (D33, D58) always wait**: they never get the timer. `request_approval` (the agent
 *   asking a person to approve something) waits too: the option is about tool calls.
 * - A refusal only narrows what the run does; it is never an approval (D5).
 * - "Approve and finish": the person the run asked (or an admin), in an app session, starts the
 *   next turn of the same provider session on their own limit (D9, answer b) where exactly that
 *   call is allowed once. The first click wins (409 after). When the session cannot be continued
 *   the click is refused with the reason and nothing is started.
 */

const AGENT_MESSAGE = (minutes: number) =>
  `Nobody was available to approve this call within ${minutes} minutes, so it was refused. Do not repeat it in this run. ` +
  'Find another way to reach the goal without it, or finish what you can and say clearly in your final answer which step still needs this call. ' +
  'A person can approve it later ("Approve and finish").';

/** The timer to put on a tool approval of this run, or null (policy `wait`, no long flow, a stop rule). */
export async function refusalFor(
  db: Queryable,
  input: { runId: Id; kind: 'tool' | 'request'; stopRule: boolean; askedAt?: number },
  onRefused: (approval: AgentApproval, waitedMs: number) => Promise<void>,
): Promise<RefuseWhenUnanswered | null> {
  // stop rules always wait for a person (D33, D57); so does the agent's own request_approval
  if (input.stopRule || input.kind !== 'tool') return null;
  const longFlow = await getRunLongFlow(db, input.runId);
  if (longFlow?.toolApprovalPolicy !== 'refuse_after_15m') return null;
  const minutes = Math.round(TOOL_APPROVAL_REFUSE_AFTER_MS / 60_000);
  const askedAt = input.askedAt ?? approvalClock.now();
  return {
    at: askedAt + TOOL_APPROVAL_REFUSE_AFTER_MS,
    comment: `Refused automatically: nobody answered within ${minutes} minutes ("refuse after 15 minutes and continue").`,
    agentMessage: AGENT_MESSAGE(minutes),
    onRefused: (approval) => onRefused(approval, Math.max(0, approvalClock.now() - askedAt)),
  };
}

// ---- storage -------------------------------------------------------------------------------

interface RefusalRow {
  id: Id;
  orgId: Id;
  runId: Id;
  agentId: Id;
  approvalId: Id;
  principalId: Id;
  waitedMs: number;
  refusedAt: string;
  finishBy: Id | null;
  finishByName: string | null;
  finishAt: string | null;
  finishRequestId: string | null;
  finishRunId: Id | null;
  grantUsedAt: string | null;
  title: string;
  tool: string | null;
  input: unknown;
}

const SELECT = (db: Queryable) => db`
  SELECT f.*, ap.title, ap.tool, ap.input, coalesce(nullif(u.name, ''), u.email) AS finish_by_name
  FROM agent_tool_refusals f
  JOIN agent_approvals ap ON ap.id = f.approval_id
  LEFT JOIN users u ON u.id = f.finish_by`;

const iso = (v: string | null) => (v ? new Date(v).toISOString() : null);

function view(row: RefusalRow): ToolRefusal {
  return {
    id: row.id,
    runId: row.runId,
    agentId: row.agentId,
    approvalId: row.approvalId,
    principalId: row.principalId,
    title: row.title,
    tool: row.tool,
    waitedMs: row.waitedMs,
    refusedAt: iso(row.refusedAt)!,
    finish: row.finishAt
      ? {
          by: row.finishBy ? { id: row.finishBy, name: row.finishByName ?? '' } : null,
          at: iso(row.finishAt)!,
          runId: row.finishRunId,
          usedAt: iso(row.grantUsedAt),
        }
      : null,
  };
}

async function getRow(db: Queryable, id: Id): Promise<RefusalRow | null> {
  const [row] = await db<RefusalRow[]>`${SELECT(db)} WHERE f.id = ${id}`;
  return row ?? null;
}

export async function recordRefusal(db: Queryable, approval: AgentApproval, waitedMs: number): Promise<ToolRefusal> {
  const [row] = await db<{ id: Id }[]>`
    INSERT INTO agent_tool_refusals (org_id, run_id, agent_id, approval_id, principal_id, waited_ms)
    VALUES (${approval.orgId}, ${approval.runId}, ${approval.agentId}, ${approval.id}, ${approval.actingUserId}, ${Math.round(waitedMs)})
    ON CONFLICT (approval_id) DO UPDATE SET approval_id = EXCLUDED.approval_id
    RETURNING id`;
  return view((await getRow(db, row!.id))!);
}

export async function listRefusals(db: Queryable, runId: Id): Promise<ToolRefusal[]> {
  const rows = await db<RefusalRow[]>`${SELECT(db)} WHERE f.run_id = ${runId} ORDER BY f.refused_at`;
  return rows.map(view);
}

/** Stable JSON (sorted keys) without the free-text `description` the agent adds to a call. */
function callKey(tool: string | null | undefined, input: unknown): string {
  const stable = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object')
      return `{${Object.keys(v)
        .sort()
        .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
        .join(',')}}`;
    return JSON.stringify(v ?? null);
  };
  const top = input && typeof input === 'object' && !Array.isArray(input) ? Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'description')) : input;
  return `${tool ?? ''}\u0000${stable(top)}`;
}

/**
 * Bind a claimed refusal to the follow-up run "Approve and finish" started. Only the person who
 * claimed it, and only once: a refusal named by anyone else is ignored.
 */
export async function bindFinishRun(db: Queryable, refusalId: Id, input: { runId: Id; actingUserId: Id }): Promise<boolean> {
  const rows = await db`
    UPDATE agent_tool_refusals SET finish_run_id = ${input.runId}
    WHERE id = ${refusalId} AND finish_by = ${input.actingUserId} AND finish_run_id IS NULL AND grant_used_at IS NULL
    RETURNING id`;
  return rows.length > 0;
}

/**
 * The one allowed use of "Approve and finish" in this run: the same tool with the same input as
 * the refused call (the call's free-text `description` aside). Used at most once (atomic).
 */
export async function takeGrant(db: Queryable, runId: Id, call: { tool: string | null | undefined; input: unknown }): Promise<ToolRefusal | null> {
  const rows = await db<RefusalRow[]>`${SELECT(db)} WHERE f.finish_run_id = ${runId} AND f.grant_used_at IS NULL`;
  const key = callKey(call.tool, call.input);
  const match = rows.find((r) => callKey(r.tool, r.input) === key);
  if (!match) return null;
  const used = await db`UPDATE agent_tool_refusals SET grant_used_at = now() WHERE id = ${match.id} AND grant_used_at IS NULL RETURNING id`;
  return used.length ? view((await getRow(db, match.id))!) : null;
}

// ---- "Approve and finish" ------------------------------------------------------------------

const ACTIVE = new Set(['queued', 'running', 'blocked', 'waiting_for_runner']);

export interface FinishDeps {
  readable: (userId: Id, run: AgentRunDetails) => Promise<boolean>;
  start: (agentId: Id, options: { prompt: string; actingUserId: Id; context: AgentRunDetails['context']; idempotencyKey: string; approveOnce: Id }) => Promise<{ runId: Id }>;
}

export async function approveAndFinish(
  ctx: ModuleContext,
  deps: FinishDeps,
  input: { refusalId: Id; user: { id: Id; client?: string | undefined }; requestId: string },
): Promise<{ refusal: ToolRefusal; runId: Id }> {
  const { db } = ctx;
  const row = await getRow(db, input.refusalId);
  const run = row ? await repo.getRun(db, row.runId) : null;
  const role = row ? await ctx.identity.getOrgRole(input.user.id, row.orgId) : null;
  // D11: only people who may read the run see that the refusal exists
  if (!row || !run || !role || !(await deps.readable(input.user.id, run))) throw notFound(sm('toolRefusalNotFound'));
  if (input.user.client === 'api') throw forbidden(sm('approveAndFinishApiToken'));
  // the same people who could have answered the approval (approvals route)
  if (row.principalId !== input.user.id && !roleAtLeast(role, 'admin')) throw forbidden(sm('approveAndFinishNotAllowed'));
  // a retry of the same click returns what it started
  if (row.finishAt) {
    if (row.finishBy === input.user.id && row.finishRequestId === input.requestId && row.finishRunId) return { refusal: view(row), runId: row.finishRunId };
    throw conflict(sm('approveAndFinishTaken'));
  }
  if (ACTIVE.has(run.status)) throw conflict(sm('approveAndFinishRunActive'));
  // the next turn of the same session, on the clicker's account (D9): without one, say so and start nothing
  const session = await repo.findRunSession(db, run.id, { agentId: run.agentId, executorId: input.user.id, provider: run.provider });
  if (!session) throw new HttpError(410, 'gone', sm('approveAndFinishSessionGone'));
  // the first click wins
  const claimed = await db`
    UPDATE agent_tool_refusals SET finish_by = ${input.user.id}, finish_at = now(), finish_request_id = ${input.requestId}
    WHERE id = ${row.id} AND finish_at IS NULL RETURNING id`;
  if (!claimed.length) throw conflict(sm('approveAndFinishTaken'));
  let started: { runId: Id };
  try {
    started = await deps.start(run.agentId, {
      prompt: finishPrompt(row),
      actingUserId: input.user.id,
      context: followUpContext(run),
      idempotencyKey: `approve-and-finish:${row.id}`,
      approveOnce: row.id,
    });
  } catch (err) {
    // nothing started (e.g. the clicker's limit is used up): the click can be tried again
    await db`UPDATE agent_tool_refusals SET finish_by = NULL, finish_at = NULL, finish_request_id = NULL WHERE id = ${row.id} AND finish_run_id IS NULL`;
    throw err;
  }
  await ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: input.user.id }, action: 'agent.tool_refusal.finish', target: row.id, data: { runId: run.id, followUpRunId: started.runId } });
  return { refusal: view((await getRow(db, row.id))!), runId: started.runId };
}

function finishPrompt(row: RefusalRow): string {
  const input = JSON.stringify(row.input ?? null);
  return [
    `A person approved the tool call that was refused earlier because nobody was available: "${row.title.slice(0, 300)}".`,
    `It is allowed once now, exactly as it was asked: tool \`${row.tool ?? ''}\` with the input ${input.length > 2000 ? `${input.slice(0, 2000)}…` : input}.`,
    'Make that call, then finish the work it was needed for. Any other call that needs approval is asked as usual.',
  ].join('\n');
}

// ---- routes (mounted at /api/agents) -------------------------------------------------------

/**
 * - `GET /runs/:runId/tool-refusals`: the run's refused calls (same visibility as the run, D11)
 * - `POST /tool-refusals/:refusalId/finish {requestId}`: "Approve and finish"
 */
export function registerToolRefusalRoutes(ctx: ModuleContext, deps: { start: FinishDeps['start'] }): void {
  const { app, auth, db } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const access = createRunAccess(ctx);
  const uuid = z.string().uuid('Invalid identifier');

  app.get('/runs/:runId/tool-refusals', member, async (req) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const run = await repo.getRun(db, runId);
    if (!run || run.orgId !== auth.org(req).id || !(await access.canRead(auth.user(req).id, run))) throw notFound(sm('runNotFound'));
    return { refusals: await listRefusals(db, runId) } satisfies RunToolRefusalsResponse;
  });

  app.post('/tool-refusals/:refusalId/finish', member, async (req) => {
    const { refusalId } = z.object({ refusalId: uuid }).parse(req.params);
    const body = approveAndFinishBodySchema.parse(req.body);
    const user = auth.user(req);
    const out = await approveAndFinish(ctx, { readable: (userId, run) => access.canRead(userId, run), start: deps.start }, { refusalId, user, requestId: body.requestId });
    return out satisfies ApproveAndFinishResponse;
  });
}
