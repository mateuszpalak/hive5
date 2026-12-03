import { randomUUID } from 'node:crypto';
import {
  AGENT_DECISION_REF_PREFIX,
  agentDecisionInputSchema,
  canEnableDecideAndReport,
  flowBudgetSchema,
  longFlowSettingsSchema,
  resolveRunPayer,
  type AgentDecision,
  type Audience,
  type AgentDecisionChange,
  type AgentDecisionChangeDelivery,
  type AgentDecisionCheckpoint,
  type AgentDecisionImpact,
  type AgentDecisionInput,
  type AgentDecisionInputParsed,
  type AgentDecisionOption,
  type AgentDecisionSource,
  type AgentDecisionStatus,
  type DecideAndReportSettings,
  type Id,
  type LongFlowRequest,
  type RunLongFlow,
  type ToolApprovalPolicy,
} from '@hive/contracts';
import { badRequest, forbidden, HttpError, notFound, sm, type ModuleContext, type Queryable } from '../../sdk.ts';
import * as repo from './repo.ts';
import { reviewGitFor, type ReviewGit } from './review-git.ts';

/**
 * PLQ-561 (D57) "Decide and report": the run's long-flow settings (`agent_run_long_flow`) and the
 * agent decisions it records (`agent_run_decisions`, migration 259).
 *
 * This file is the storage and the rules for switching the mode on. What the tools do in the mode
 * (PR 2), Inbox (PR 3), "Change to…" (PR 4), the workflow node (PR 5) and the flow budget (PR 7)
 * build on it. The flow budget is enforced in flow-budget.ts.
 */

// ---- long-flow settings --------------------------------------------------------------------

interface LongFlowRow {
  runId: Id;
  orgId: Id;
  flowId: Id;
  mode: 'decide_and_report';
  budget: unknown;
  toolApprovalPolicy: ToolApprovalPolicy;
  planFirstAtStart: boolean;
  resumeAfterReset: boolean | null;
  enabledBy: Id | null;
  createdAt: string;
}

function longFlowView(row: LongFlowRow): RunLongFlow {
  return {
    runId: row.runId,
    orgId: row.orgId,
    flowId: row.flowId,
    mode: row.mode,
    budget: flowBudgetSchema.parse(row.budget),
    toolApprovalPolicy: row.toolApprovalPolicy,
    planFirstAtStart: row.planFirstAtStart,
    resumeAfterReset: row.resumeAfterReset === true,
    enabledBy: row.enabledBy,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function getRunLongFlow(db: Queryable, runId: Id): Promise<RunLongFlow | null> {
  const [row] = await db<LongFlowRow[]>`SELECT * FROM agent_run_long_flow WHERE run_id = ${runId}`;
  return row ? longFlowView(row) : null;
}

export async function insertRunLongFlow(db: Queryable, input: { runId: Id; orgId: Id; flowId: Id; settings: DecideAndReportSettings; enabledBy: Id }): Promise<RunLongFlow> {
  const { settings } = input;
  await db`
    INSERT INTO agent_run_long_flow (run_id, org_id, flow_id, mode, budget, tool_approval_policy, plan_first_at_start, resume_after_reset, enabled_by)
    VALUES (${input.runId}, ${input.orgId}, ${input.flowId}, 'decide_and_report', ${db.json(settings.budget as never)},
            ${settings.toolApprovalPolicy}, ${settings.planFirstAtStart}, ${settings.resumeAfterReset ?? false}, ${input.enabledBy})
    ON CONFLICT (run_id) DO NOTHING`;
  return (await getRunLongFlow(db, input.runId))!;
}

/**
 * Check a request to start a run in decide-and-report mode before the run exists. Returns the
 * settings to store, or null for the default `ask` mode (absent or `mode: 'ask'`: switching off
 * is always allowed). Throws 403 when the person may not switch it on, 400 for a request that
 * claims a flow it does not belong to.
 */
export async function checkLongFlowRequest(
  ctx: ModuleContext,
  input: { request: LongFlowRequest | undefined; orgId: Id; payerId: Id; provenanceKind: string | undefined },
): Promise<DecideAndReportSettings | null> {
  const { request } = input;
  if (!request || request.settings.mode === 'ask') return null;
  // an agent-started run (agent → agent, delegation) never switches the mode on, whatever it claims
  const via = input.provenanceKind === 'agent' ? 'agent' : request.via;
  const role = await ctx.identity.getOrgRole(request.enabledBy, input.orgId);
  const verdict = canEnableDecideAndReport({ enabledBy: request.enabledBy, via, payerId: input.payerId, role });
  if (!verdict.ok) {
    switch (verdict.reason) {
      case 'api_token':
        throw forbidden(sm('decideAndReportApiToken'));
      case 'agent':
        throw forbidden(sm('decideAndReportAgent'));
      case 'not_payer_or_admin':
        throw forbidden(sm('decideAndReportPayerOrAdmin'));
    }
  }
  // re-validate (defaults included): a server caller may have built the settings by hand
  const parsed = longFlowSettingsSchema.safeParse(request.settings);
  if (!parsed.success || parsed.data.mode !== 'decide_and_report') throw badRequest(sm('decideAndReportBudgetRequired'));
  return parsed.data;
}

// ---- agent decisions -----------------------------------------------------------------------

interface DecisionRow {
  id: Id;
  orgId: Id;
  runId: Id;
  agentId: Id;
  agentName: string;
  flowId: Id;
  workflowRunId: Id | null;
  workflowNodeId: string | null;
  channelId: Id | null;
  conversationId: Id | null;
  principalId: Id;
  payerId: Id;
  source: AgentDecisionSource;
  question: string;
  options: AgentDecisionOption[];
  chosenKey: AgentDecision['chosenKey'];
  reason: string;
  context: string | null;
  impact: AgentDecisionImpact;
  checkpoint: AgentDecisionCheckpoint;
  status: AgentDecisionStatus;
  changeKey: AgentDecision['chosenKey'] | null;
  changeText: string | null;
  changeBy: Id | null;
  changeByName: string | null;
  changeAt: string | null;
  changeRequestId: string | null;
  changeDelivery: AgentDecisionChangeDelivery | null;
  changeError: string | null;
  revisionRunId: Id | null;
  revisionWorkflowRunId: Id | null;
  supersedes: Id | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT = (db: Queryable) => db`
  SELECT d.*, a.name AS agent_name, coalesce(nullif(u.name, ''), u.email) AS change_by_name
  FROM agent_run_decisions d
  JOIN agents a ON a.id = d.agent_id
  LEFT JOIN users u ON u.id = d.change_by`;

function decisionView(row: DecisionRow): AgentDecision {
  const change: AgentDecisionChange | null =
    row.changeKey && row.changeAt
      ? {
          key: row.changeKey,
          text: row.changeText,
          by: row.changeBy ? { id: row.changeBy, name: row.changeByName ?? 'someone outside the team' } : null,
          at: new Date(row.changeAt).toISOString(),
          requestId: row.changeRequestId ?? '',
          delivery: row.changeDelivery,
          error: row.changeError,
        }
      : null;
  return {
    id: row.id,
    orgId: row.orgId,
    runId: row.runId,
    agentId: row.agentId,
    agentName: row.agentName,
    flowId: row.flowId,
    workflowRunId: row.workflowRunId,
    workflowNodeId: row.workflowNodeId,
    channelId: row.channelId,
    conversationId: row.conversationId,
    principalId: row.principalId,
    payerId: row.payerId,
    source: row.source,
    question: row.question,
    options: row.options,
    chosenKey: row.chosenKey,
    reason: row.reason,
    context: row.context,
    impact: row.impact,
    checkpoint: row.checkpoint ?? {},
    status: row.status,
    change,
    revisionRunId: row.revisionRunId,
    revisionWorkflowRunId: row.revisionWorkflowRunId,
    supersedes: row.supersedes,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

export async function getDecision(db: Queryable, id: Id): Promise<AgentDecision | null> {
  const [row] = await db<DecisionRow[]>`${SELECT(db)} WHERE d.id = ${id}`;
  return row ? decisionView(row) : null;
}

export async function listDecisions(db: Queryable, query: { runId: Id } | { orgId: Id; flowId: Id }): Promise<AgentDecision[]> {
  const rows =
    'runId' in query
      ? await db<DecisionRow[]>`${SELECT(db)} WHERE d.run_id = ${query.runId} ORDER BY d.created_at, d.id LIMIT 1000`
      : await db<DecisionRow[]>`${SELECT(db)} WHERE d.org_id = ${query.orgId} AND d.flow_id = ${query.flowId} ORDER BY d.created_at, d.id LIMIT 1000`;
  return rows.map(decisionView);
}

/**
 * PLQ-561 PR 3: recent decisions (newest first) the Inbox looks at for a person: those reported to
 * them and those of conversations (the caller checks membership and run access).
 */
export async function listRecentDecisions(db: Queryable, query: { orgId: Id; userId: Id; days: number; limit: number }): Promise<AgentDecision[]> {
  const rows = await db<DecisionRow[]>`${SELECT(db)}
    WHERE d.org_id = ${query.orgId} AND d.created_at > now() - make_interval(days => ${query.days}) AND d.status <> 'superseded'
      AND (d.principal_id = ${query.userId} OR d.channel_id IS NOT NULL)
    ORDER BY d.created_at DESC, d.id DESC LIMIT ${query.limit}`;
  return rows.map(decisionView);
}

const str = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

/** the audience of a decision's events: its conversation (D11: only its members) and the person reported to */
export function decisionAudience(d: AgentDecision): Audience {
  const users = { users: [d.principalId] };
  return d.channelId ? [{ channel: d.channelId }, users] : users;
}

/**
 * Store an agent decision of a decide-and-report run and emit `agent.decision.recorded`.
 * Refused for runs in `ask` mode and for `irreversible` choices (those wait for a person).
 */
export async function recordDecision(ctx: ModuleContext, input: { runId: Id; decision: AgentDecisionInput }, deps: { git?: ReviewGit } = {}): Promise<AgentDecision> {
  const { db } = ctx;
  const parsed = agentDecisionInputSchema.safeParse(input.decision);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? sm('invalidAgentDecision'));
  const d = parsed.data;
  const run = await repo.getRun(db, input.runId);
  if (!run) throw notFound(sm('runNotFound'));
  const longFlow = await getRunLongFlow(db, run.id);
  if (!longFlow) throw new HttpError(409, 'not_decide_and_report', sm('runNotDecideAndReport'));
  if (d.impact === 'irreversible') throw new HttpError(400, 'irreversible_decision', sm('irreversibleDecisionWaits'));
  const context = (run.context ?? {}) as Record<string, unknown>;
  const payer = resolveRunPayer(run);
  if (d.supersedes) {
    const [old] = await db<{ orgId: Id }[]>`SELECT org_id FROM agent_run_decisions WHERE id = ${d.supersedes}`;
    if (!old || old.orgId !== run.orgId) throw badRequest(sm('invalidAgentDecision'));
  }
  // the checkpoint: the caller's turn / step attempt when it knows them, else the run's current
  // turn; the worktree snapshot and the review version always come from the server
  const id = randomUUID();
  const git = deps.git ?? reviewGitFor(ctx);
  const point = await decisionCheckpoint(ctx, git, { runId: run.id, orgId: run.orgId, decisionId: id });
  const checkpoint: AgentDecisionCheckpoint = { turn: point.turn, ...d.checkpoint, ...point.worktree };
  let saved: { id: Id; supersededFrom: AgentDecisionStatus | null };
  try {
    saved = await insertDecision(db, { id, run, longFlow, context, payerId: payer.userId, d, checkpoint });
  } catch (err) {
    if (point.cwd && checkpoint.worktreeRef) await git.deleteRef(point.cwd, checkpoint.worktreeRef).catch(() => {});
    throw err;
  }
  const decision = (await getDecision(db, saved.id))!;
  await ctx.bus.emit('agent.decision.recorded', { decision }, { audience: decisionAudience(decision) });
  if (d.supersedes && saved.supersededFrom) {
    const previous = await getDecision(db, d.supersedes);
    if (previous) await ctx.bus.emit('agent.decision.changed', { decision: previous, previousStatus: saved.supersededFrom }, { audience: decisionAudience(previous) });
  }
  return decision;
}

async function insertDecision(
  db: Queryable,
  input: {
    id: Id;
    run: { id: Id; orgId: Id; agentId: Id; actingUserId: Id };
    longFlow: RunLongFlow;
    context: Record<string, unknown>;
    payerId: Id;
    d: AgentDecisionInputParsed;
    checkpoint: AgentDecisionCheckpoint;
  },
): Promise<{ id: Id; supersededFrom: AgentDecisionStatus | null }> {
  const { run, longFlow, context, d, checkpoint } = input;
  return db.begin(async (tx) => {
    const [row] = await tx<{ id: Id }[]>`
      INSERT INTO agent_run_decisions (id, org_id, run_id, agent_id, flow_id, workflow_run_id, workflow_node_id, channel_id, conversation_id,
                                       principal_id, payer_id, source, question, options, chosen_key, reason, context, impact, checkpoint, supersedes)
      VALUES (${input.id}, ${run.orgId}, ${run.id}, ${run.agentId}, ${longFlow.flowId}, ${str(context['workflowRunId'])},
              ${d.workflowNodeId ?? (typeof context['workflowNodeId'] === 'string' ? context['workflowNodeId'].slice(0, 200) : null)},
              ${str(context['channelId'])}, ${str(context['conversationId'])}, ${run.actingUserId}, ${input.payerId},
              ${d.source}, ${d.question}, ${tx.json(d.options as never)}, ${d.chosenKey}, ${d.reason}, ${d.context ?? null}, ${d.impact},
              ${tx.json(checkpoint as never)}, ${d.supersedes ?? null})
      RETURNING id`;
    const [old] = d.supersedes
      ? await tx<{ previous: AgentDecisionStatus }[]>`
          UPDATE agent_run_decisions n SET status = 'superseded', updated_at = now()
          FROM (SELECT id, status AS previous FROM agent_run_decisions WHERE id = ${d.supersedes} AND org_id = ${run.orgId} FOR UPDATE) p
          WHERE n.id = p.id AND p.previous <> 'superseded'
          RETURNING p.previous`
      : [];
    return { id: row!.id, supersededFrom: old?.previous ?? null };
  });
}

/**
 * Where the work was at the decision: the run's current turn, the open result review (D28) of its
 * worktree and its latest version, and a snapshot of the worktree on the hidden ref
 * `refs/hive/decisions/<decision id>` (the same plumbing as result versions: a temporary index and
 * a commit only that ref points to; the branch, index and files stay untouched).
 *
 * Only runs with a start snapshot (`agent_runs.start_commit`) get one: server runs in a task
 * worktree (`ResultReviews.beginRun`) and, since PLQ-572, device runs in a mapped repository
 * (`ResultReviews.beginDeviceRun`; the snapshot and the ref are made on the device). Runs without a
 * git worktree get none (`worktreeRef` stays empty). A failing snapshot (an offline device) never
 * blocks the decision.
 */
async function decisionCheckpoint(
  ctx: ModuleContext,
  git: ReviewGit,
  input: { runId: Id; orgId: Id; decisionId: Id },
): Promise<{ turn: number; worktree: Pick<AgentDecisionCheckpoint, 'worktreeRef' | 'reviewId' | 'version'>; cwd: string | null }> {
  const { db } = ctx;
  const [done] = await db<{ n: number }[]>`SELECT coalesce(max(turn), 0)::int AS n FROM agent_turn_usage WHERE run_id = ${input.runId}`;
  // usage rows are written when a turn ends: the decision happens in the next one
  const turn = Math.min((done?.n ?? 0) + 1, 100_000);
  const checkpoint: Pick<AgentDecisionCheckpoint, 'worktreeRef' | 'reviewId' | 'version'> = {};
  const [run] = await db<{ startCommit: string | null; cwd: string | null }[]>`SELECT start_commit, cwd FROM agent_runs WHERE id = ${input.runId}`;
  const cwd = run?.startCommit && run.cwd && git.isRepository(run.cwd) ? run.cwd : null;
  if (!cwd) return { turn, worktree: checkpoint, cwd: null };
  const [review] = await db<{ id: Id; version: number | null }[]>`
    SELECT r.id, (SELECT max(v.version) FROM agent_result_versions v WHERE v.review_id = r.id) AS version
    FROM agent_result_reviews r WHERE r.org_id = ${input.orgId} AND r.workspace = ${cwd} AND r.status <> 'merged'
    ORDER BY r.created_at DESC LIMIT 1`;
  if (review) {
    checkpoint.reviewId = review.id;
    if (review.version) checkpoint.version = review.version;
  }
  try {
    const snap = await git.snapshot(cwd);
    const ref = `${AGENT_DECISION_REF_PREFIX}${input.decisionId}`;
    await git.commit(cwd, { tree: snap.tree, parent: snap.head, message: `Hive5: worktree at agent decision ${input.decisionId}`, ref });
    checkpoint.worktreeRef = ref;
  } catch (err) {
    ctx.log.warn({ err, runId: input.runId }, 'agent decision: worktree snapshot failed');
  }
  return { turn, worktree: checkpoint, cwd };
}
