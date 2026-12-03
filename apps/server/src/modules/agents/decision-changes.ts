import {
  changeAgentDecisionSchema,
  exhaustedLimitWindow,
  parseDeviceWorkspace,
  resolveRunPayer,
  type AgentDecision,
  type AgentDecisionChangeConflict,
  type AgentDecisionChangeDelivery,
  type AgentDecisionStatus,
  type ChangeAgentDecisionRequest,
  type ChangeAgentDecisionResponse,
  type Id,
  type LongFlowRequest,
  type ProvidersService,
  type RunAgentOptions,
  type RunStatus,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { badRequest, conflict, forbidden, HttpError, notFound, sm, type ModuleContext } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { canActOnDecision } from './decision-report.ts';
import { decisionAudience, getDecision, getRunLongFlow } from './decide-and-report.ts';
import * as repo from './repo.ts';
import { followUpContext, type ResultReviews, type ReviewActor } from './reviews.ts';
import type { FlowBudgets } from './flow-budget.ts';
import { providerLabel } from './runner.ts';
import type { AgentRunDetails } from './types.ts';

/**
 * PLQ-561 PR 4 (D57): "Change to…" on an agent decision, server side.
 *
 * `POST /api/agents/decisions/:id/change {key, text?, requestId}` (contract:
 * `changeAgentDecisionSchema` / `ChangeAgentDecisionResponse` in `@hive/contracts`).
 *
 * - Who: an app session (never a personal API token, like D28 / D35) of the person the decision is
 *   reported to, a member of its conversation, or an admin, and only while they may read the run's
 *   content (never someone else's DM, D11): the same rule as "OK, keep it" (`canActOnDecision`).
 *   Others get 403, people who cannot see the run 404.
 * - First click wins (like D30): a conditional UPDATE `decided | confirmed → change_requested`;
 *   a second, different click gets 409 `decision_already_changed` with who changed it; the same
 *   `requestId` returns the stored result. A decision whose revision already ended (`applied` /
 *   `failed`) is changed through a new record with `supersedes` (the old one becomes `superseded`).
 * - The person who clicks pays (D9, answer b): the revision runs with them as the acting user, so
 *   `resolveRunPayer` names them. Without a connected account or with a used-up limit the click is
 *   refused (`payer_no_account` / `limit_exhausted`, the UI offers "Hand off…"); never another
 *   account.
 * - What the agent gets: a steer of the running turn when the deciding run still works, takes
 *   steering and the clicker is its payer; otherwise the change waits for the end of the run
 *   (`queued`). After the run: the next turn of the same session (`turn`, like "Revise"), or a new
 *   run with the context when the session is gone (`new_run`). A worktree with a result review goes
 *   through "Revise" (D28): the result is a new version and an earlier acceptance is withdrawn.
 *   Status: `change_requested → applying → applied | failed`, `revision_run_id` set.
 * - Flow budget (PLQ-561 PR 7): a revision of a decide-and-report run joins the same flow
 *   (`agent_run_long_flow` with the decision's `flow_id`, same budget and tool approval policy, no
 *   second "plan first"), so whatever counts the runs of a flow counts the revision as well.
 * - Workflow decision points (PLQ-561 part 6): the change starts a revision run of the workflow from
 *   that point (`WorkflowsService.startRevision`, delivery `workflow_revision`,
 *   `revision_workflow_run_id`), started and paid by the person who clicked. A flow that still runs
 *   answers 409 `workflow_run_running` (and the claim is undone) unless the click says
 *   `stopRunning`. The record becomes `applied` / `failed` when the revision run ends
 *   (`onWorkflowRunEnded`, `workflow.run.updated`).
 * - Not here: "Start from the decision point" (worktree reset to the checkpoint, a later explicit
 *   option).
 */

const ACTIVE_RUN: readonly RunStatus[] = ['queued', 'running', 'blocked', 'waiting_for_runner'];
const FINISHED_RUN: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];
const MAX_SUMMARY_CHARS = 1500;
const MAX_ERROR_CHARS = 500;
/** how long a repeated request waits for the first one's delivery */
const REPLAY_WAIT_MS = 10_000;

export interface DecisionChangeDeps {
  /** start a run (RunManager.start) */
  start(agentId: Id, options: RunAgentOptions): Promise<{ runId: Id }>;
  /** steer a running turn (RunManager.steer); throws `not_steerable` / `run_paused` when it cannot */
  steer(runId: Id, text: string, author: { id: Id; name: string }): Promise<void>;
  /** `serverStatus` (PLQ-576): the server login, for runs on the server only; `status` answers from devices outside the transitional mode */
  providers: Pick<ProvidersService, 'status' | 'latestLimits'> & { serverStatus?: ProvidersService['status'] };
  reviews: Pick<ResultReviews, 'openFor' | 'revise'>;
  /** PLQ-561 PR 7: the flow budget (a parked or ended flow takes no revision) */
  flowBudgets?: Pick<FlowBudgets, 'get'> | null;
}

type Person = { id: Id; name: string };

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function optionText(d: Pick<AgentDecision, 'options'>, key: string): string {
  const o = d.options.find((x) => x.key === key);
  return o ? `${o.key} (${o.label})` : key;
}

/** the choice that is in force now: the agent's, or the applied change */
function currentChoice(d: AgentDecision): string {
  return d.status === 'applied' && d.change ? d.change.key : d.chosenKey;
}

/**
 * The message the agent gets: who changed which decision from what to what, their note, and the
 * instruction to apply it and keep the rest. Without the earlier session (`new_run`) the context
 * comes along: the original instruction and result, the result version, the decision itself.
 * Question, options and reason are the agent's own output (data); the note is the person's words.
 */
export function decisionChangeMessage(input: {
  decision: AgentDecision;
  from: string;
  to: string;
  text: string | null;
  by: string;
  context?: { run: Pick<AgentRunDetails, 'id' | 'prompt' | 'result'>; review: { id: Id; version: number | null } | null } | null;
}): string {
  const { decision: d } = input;
  const lines = [`${input.by} changed your decision "${d.question}" from ${optionText(d, input.from)} to ${optionText(d, input.to)}.`];
  if (input.text?.trim()) lines.push('', `Their note: ${input.text.trim()}`);
  if (input.context) {
    const { run, review } = input.context;
    lines.push(
      '',
      'The earlier session of this work is not available, so here is the context:',
      `- Original instruction (run ${run.id}): ${clip(run.prompt.trim(), MAX_SUMMARY_CHARS)}`,
      `- Result of that run: ${run.result?.trim() ? clip(run.result.trim(), MAX_SUMMARY_CHARS) : '(none recorded)'}`,
    );
    if (review) lines.push(`- Result review ${review.id}${review.version ? `, latest version v${review.version}` : ''} (the working directory holds that state)`);
    lines.push(
      `- The decision (${d.id}${d.checkpoint.turn ? `, turn ${d.checkpoint.turn}` : ''}): options ${d.options.map((o) => `${o.key}: ${o.label}${o.description ? ` (${o.description})` : ''}`).join('; ')}.`,
    );
    lines.push(`  You chose ${d.chosenKey} because: ${d.reason}`);
  }
  lines.push('', 'Apply the change: redo what depended on the old choice and keep the rest of the work as it is. Do not decide this question again; if the new option cannot work, say why.');
  return lines.join('\n');
}

export class DecisionChanges {
  readonly #ctx: ModuleContext;
  readonly #deps: DecisionChangeDeps;
  readonly #access: ReturnType<typeof createRunAccess>;

  constructor(ctx: ModuleContext, deps: DecisionChangeDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#access = createRunAccess(ctx);
  }

  // ---- the click -------------------------------------------------------------------------------

  async change(id: Id, actor: ReviewActor, orgId: Id, body: ChangeAgentDecisionRequest): Promise<ChangeAgentDecisionResponse> {
    if (actor.client === 'api') throw forbidden(sm('agentDecisionAppOnly'));
    const { db } = this.#ctx;
    const decision = await getDecision(db, id);
    if (!decision || decision.orgId !== orgId) throw notFound(sm('agentDecisionNotFound'));
    const run = await repo.getRun(db, decision.runId);
    if (!run) throw notFound(sm('agentDecisionNotFound'));
    const may = await this.#mayChange(actor.id, decision, run);
    if (may === 'hidden') throw notFound(sm('agentDecisionNotFound'));
    if (may === 'forbidden') throw forbidden(sm('agentDecisionNotYours'));

    const replay = await this.#replay(id, actor, orgId, body.requestId);
    if (replay) return replay;

    // PLQ-561 part 6: a workflow decision point is changed through a revision run of the workflow
    if (decision.source === 'workflow_node' && (!decision.workflowRunId || !decision.workflowNodeId || !this.#ctx.services.optional('workflows')?.startRevision)) {
      throw new HttpError(409, 'decision_change_unsupported', sm('decisionChangeWorkflowLater'));
    }
    if (!decision.options.some((o) => o.key === body.key)) throw badRequest(sm('decisionChangeUnknownOption', { key: body.key }));
    // first click wins: a change in flight (or a newer record) answers like the second click it is
    if (decision.status === 'change_requested' || decision.status === 'applying' || decision.status === 'superseded') throw await this.#lost(decision.id);
    if (body.key === currentChoice(decision)) throw badRequest(sm('decisionChangeSameOption'));

    // D9: the person who clicks pays; checked before anything changes, no fallback
    await this.#assertPayer(actor.id, run);
    // PLQ-561 PR 7: a flow parked on its budget waits for the payer's "Continue" / "End"
    await this.#assertFlowOpen(decision);

    let claimed: { decision: AgentDecision; previous: AgentDecisionStatus; created: boolean };
    try {
      claimed = await this.#claim(decision, actor, body);
    } catch (err) {
      // a concurrent click with the same request id won the claim (or the insert)
      if (isUniqueViolation(err) || (err instanceof HttpError && err.code === 'decision_already_changed')) {
        const again = await this.#replay(id, actor, orgId, body.requestId);
        if (again) return again;
      }
      throw err;
    }
    await this.#emitChanged(claimed.decision, claimed.previous, claimed.created ? decision : null);

    let delivered: { delivery: AgentDecisionChangeDelivery; revisionRunId: Id | null; revisionWorkflowRunId?: Id | null };
    try {
      delivered =
        decision.source === 'workflow_node'
          ? await this.#startWorkflowRevision(claimed.decision, actor, body.requestId, body.stopRunning === true)
          : await this.#deliver(claimed.decision, run, actor, body.requestId);
    } catch (err) {
      await this.#revert(claimed, decision);
      throw err;
    }
    const after = (await getDecision(db, claimed.decision.id))!;
    await this.#ctx.audit({
      orgId,
      actor: { kind: 'user', id: actor.id },
      action: 'agent.decision.change_requested',
      target: after.id,
      data: {
        runId: after.runId,
        from: currentChoice(decision),
        to: body.key,
        delivery: delivered.delivery,
        revisionRunId: delivered.revisionRunId,
        ...(delivered.revisionWorkflowRunId ? { revisionWorkflowRunId: delivered.revisionWorkflowRunId } : {}),
        supersedes: claimed.created ? decision.id : null,
      },
    });
    return {
      decision: after,
      delivery: delivered.delivery,
      revisionRunId: delivered.revisionRunId,
      revisionWorkflowRunId: delivered.revisionWorkflowRunId ?? null,
      payer: { id: actor.id, name: actor.name },
      replayed: false,
    };
  }

  /**
   * Who may click: the same rule as "OK, keep it" and the `actionable` ids the UI gets
   * (`canActOnDecision`, PR 3): readers of the run's content (D11: never someone else's DM, admins
   * included) who are the person it is reported to, a member of its conversation, or an admin.
   */
  async #mayChange(userId: Id, d: AgentDecision, run: AgentRunDetails): Promise<'ok' | 'forbidden' | 'hidden'> {
    const role = await this.#ctx.auth.getOrgRole(userId, d.orgId);
    if (!role || !(await this.#access.canRead(userId, run, role))) return 'hidden';
    const chat = this.#ctx.services.optional('chat');
    const members = async (channelId: Id) => new Set(chat ? await chat.getChannelUserIds(channelId).catch(() => [] as Id[]) : []);
    return (await canActOnDecision({ decision: d, run, viewer: { userId, role } }, { access: this.#access, members })) ? 'ok' : 'forbidden';
  }

  /** the same request id: the stored result (only for the same person and the same decision) */
  async #replay(id: Id, actor: ReviewActor, orgId: Id, requestId: string): Promise<ChangeAgentDecisionResponse | null> {
    const [row] = await this.#ctx.db<{ id: Id; supersedes: Id | null; changeBy: Id | null }[]>`
      SELECT id, supersedes, change_by FROM agent_run_decisions WHERE org_id = ${orgId} AND change_request_id = ${requestId}`;
    if (!row) return null;
    if (row.changeBy !== actor.id || (row.id !== id && row.supersedes !== id)) throw conflict(sm('decisionChangeRequestReused'));
    // a concurrent first request is still delivering: wait (bounded) for its outcome
    let d = (await getDecision(this.#ctx.db, row.id))!;
    for (let waited = 0; d.status === 'change_requested' && !d.change?.delivery && waited < REPLAY_WAIT_MS; waited += 50) {
      await new Promise((r) => setTimeout(r, 50));
      const now = await getDecision(this.#ctx.db, row.id);
      // the first request failed and was undone: this one may try again
      if (!now || now.change?.requestId !== requestId) return null;
      d = now;
    }
    const by = d.change?.by ?? { id: actor.id, name: actor.name };
    return {
      decision: d,
      delivery: d.change?.delivery ?? 'queued',
      revisionRunId: d.revisionRunId,
      revisionWorkflowRunId: d.revisionWorkflowRunId,
      payer: { id: by.id, name: by.name },
      replayed: true,
    };
  }

  async #assertPayer(clickerId: Id, run: AgentRunDetails): Promise<void> {
    // the revision's payer, by the one rule (D9): the clicker is its acting user, nobody hands it off
    const payer = resolveRunPayer({ actingUserId: clickerId, executorUserId: null, context: followUpContext(run) }).userId;
    const provider = run.provider || 'claude';
    const { providers } = this.#deps;
    // server runs need the payer's server login (the transitional server runtime); device runs the
    // login on a device of the payer: `status` answers that from the devices (PLQ-576, D60), except
    // in the transitional mode, where it is the server login and device runs were never checked
    const onDevice = run.runner.startsWith('device:');
    if (!onDevice || !this.#ctx.config.modules.legacyServerRuntime) {
      // PLQ-575: outside the transitional mode a run recorded on the server revises on a device too
      const check = !onDevice && providers.serverStatus && this.#ctx.config.modules.legacyServerRuntime ? providers.serverStatus : providers.status;
      const status = await check(payer, provider).catch(() => null);
      if (!status?.connected) throw new HttpError(409, 'payer_no_account', sm('decisionChangeNoAccount', { provider: providerLabel(provider) }));
    }
    const limits = (await providers.latestLimits([payer], provider).catch(() => null))?.get(payer) ?? null;
    if (exhaustedLimitWindow(limits)) throw new HttpError(409, 'limit_exhausted', sm('decisionChangeLimit', { provider: providerLabel(provider) }));
  }

  /**
   * First click wins. `decided | confirmed`: the record itself becomes `change_requested`.
   * `applied | failed`: a new record (the choice in force now, with this change) supersedes it.
   */
  async #claim(d: AgentDecision, actor: Person, body: ChangeAgentDecisionRequest): Promise<{ decision: AgentDecision; previous: AgentDecisionStatus; created: boolean }> {
    const { db } = this.#ctx;
    const text = body.text?.trim() || null;
    if (d.status === 'decided' || d.status === 'confirmed') {
      const [row] = await db<{ previous: AgentDecisionStatus }[]>`
        UPDATE agent_run_decisions n SET status = 'change_requested', change_key = ${body.key}, change_text = ${text}, change_by = ${actor.id},
          change_at = now(), change_request_id = ${body.requestId}, change_delivery = NULL, change_error = NULL, updated_at = now()
        FROM (SELECT id, status AS previous FROM agent_run_decisions WHERE id = ${d.id} FOR UPDATE) p
        WHERE n.id = p.id AND p.previous IN ('decided', 'confirmed')
        RETURNING p.previous`;
      if (!row) throw await this.#lost(d.id);
      return { decision: (await getDecision(db, d.id))!, previous: row.previous, created: false };
    }
    // applied / failed: the revision ended; a new record carries the next change
    const created = await db.begin(async (tx) => {
      const [old] = await tx<{ status: AgentDecisionStatus }[]>`SELECT status FROM agent_run_decisions WHERE id = ${d.id} FOR UPDATE`;
      if (!old || old.status !== d.status) return null;
      const reason = d.status === 'applied' && d.change ? clip(`Changed by ${d.change.by?.name ?? 'a person'}${d.change.text ? `: ${d.change.text}` : ''}`, 2000) : d.reason;
      const [row] = await tx<{ id: Id }[]>`
        INSERT INTO agent_run_decisions (org_id, run_id, agent_id, flow_id, workflow_run_id, workflow_node_id, channel_id, conversation_id, principal_id, payer_id,
          source, question, options, chosen_key, reason, context, impact, checkpoint, supersedes,
          status, change_key, change_text, change_by, change_at, change_request_id)
        SELECT org_id, run_id, agent_id, flow_id, workflow_run_id, workflow_node_id, channel_id, conversation_id, principal_id, payer_id,
          source, question, options, ${currentChoice(d)}, ${reason}, context, impact, checkpoint, id,
          'change_requested', ${body.key}, ${text}, ${actor.id}, now(), ${body.requestId}
        FROM agent_run_decisions WHERE id = ${d.id}
        RETURNING id`;
      await tx`UPDATE agent_run_decisions SET status = 'superseded', updated_at = now() WHERE id = ${d.id}`;
      return row!.id;
    });
    if (!created) throw await this.#lost(d.id);
    return { decision: (await getDecision(db, created))!, previous: d.status, created: true };
  }

  /** the claim lost a race: answer like the second click it is */
  async #lost(id: Id): Promise<HttpError> {
    const now = await getDecision(this.#ctx.db, id);
    if (!now) return notFound(sm('agentDecisionNotFound'));
    const [newer] = await this.#ctx.db<{ id: Id }[]>`SELECT id FROM agent_run_decisions WHERE supersedes = ${id} ORDER BY created_at DESC LIMIT 1`;
    const winner = newer ? await getDecision(this.#ctx.db, newer.id) : null;
    return alreadyChanged(winner ?? now, winner ? id : null);
  }

  /** undo a claim whose delivery could not start (refused, failed to launch): the next click may try again */
  async #revert(claimed: { decision: AgentDecision; previous: AgentDecisionStatus; created: boolean }, original: AgentDecision): Promise<void> {
    const { db } = this.#ctx;
    if (claimed.created) {
      await db.begin(async (tx) => {
        await tx`DELETE FROM agent_run_decisions WHERE id = ${claimed.decision.id} AND status = 'change_requested'`;
        await tx`UPDATE agent_run_decisions SET status = ${claimed.previous}, updated_at = now() WHERE id = ${original.id} AND status = 'superseded'`;
      });
    } else {
      await db`
        UPDATE agent_run_decisions SET status = ${claimed.previous}, change_key = NULL, change_text = NULL, change_by = NULL, change_at = NULL,
          change_request_id = NULL, change_delivery = NULL, change_error = NULL, updated_at = now()
        WHERE id = ${claimed.decision.id} AND status = 'change_requested'`;
    }
    const back = await getDecision(db, original.id);
    if (back) await this.#ctx.bus.emit('agent.decision.changed', { decision: back, previousStatus: claimed.created ? 'superseded' : 'change_requested' }, { audience: decisionAudience(back) });
  }

  // ---- delivery --------------------------------------------------------------------------------

  async #deliver(d: AgentDecision, source: AgentRunDetails, actor: ReviewActor, requestId: string): Promise<{ delivery: AgentDecisionChangeDelivery; revisionRunId: Id | null }> {
    const run = (await repo.getRun(this.#ctx.db, source.id)) ?? source;
    if (ACTIVE_RUN.includes(run.status)) {
      // a steer is paid by the running turn's payer: only when that is the person who clicked (D9)
      if (resolveRunPayer(run).userId === actor.id) {
        const steered = await this.#deps.steer(run.id, this.#message(d, actor.name, null), { id: actor.id, name: actor.name }).then(
          () => true,
          (err: unknown) => {
            if (err instanceof HttpError && (err.code === 'not_steerable' || err.code === 'run_paused')) return false;
            throw err;
          },
        );
        if (steered) {
          await this.#markApplying(d, 'steer', run.id);
          return { delivery: 'steer', revisionRunId: run.id };
        }
      }
      await this.#ctx.db`UPDATE agent_run_decisions SET change_delivery = 'queued', updated_at = now() WHERE id = ${d.id} AND status = 'change_requested'`;
      // the run may have ended in between: then deliver now
      const now = await repo.getRun(this.#ctx.db, run.id);
      if (now && FINISHED_RUN.includes(now.status)) return this.#startRevision(d, now, actor, requestId);
      return { delivery: 'queued', revisionRunId: null };
    }
    return this.#startRevision(d, run, actor, requestId);
  }

  #message(d: AgentDecision, by: string, context: Parameters<typeof decisionChangeMessage>[0]['context']): string {
    return decisionChangeMessage({ decision: d, from: d.chosenKey, to: d.change!.key, text: d.change!.text, by, context });
  }

  /** the next turn of the same session, or a new run with the context when the session is gone */
  async #startRevision(d: AgentDecision, run: AgentRunDetails, actor: ReviewActor, requestId: string): Promise<{ delivery: AgentDecisionChangeDelivery; revisionRunId: Id }> {
    const provider = run.provider || 'claude';
    const sameSession = await this.#sessionOf(run, actor.id, provider);
    const delivery: AgentDecisionChangeDelivery = sameSession ? 'turn' : 'new_run';
    // a server worktree, or (PLQ-572) the device repository a device run's review is kept for
    const cwd = run.cwd && run.runner.startsWith('device:') === Boolean(parseDeviceWorkspace(run.cwd)) ? run.cwd : null;
    const review = cwd ? await this.#deps.reviews.openFor(d.orgId, cwd) : null;
    const message = this.#message(d, actor.name, sameSession ? null : { run, review: review ? { id: review.id, version: review.latestVersion } : null });
    const longFlow = await this.#flowOf(d, run.id, actor.id);
    let runId: Id;
    if (review?.latestVersion) {
      // D28: the revision makes a new version; "Revise" withdraws an earlier acceptance
      ({ runId } = await this.#deps.reviews.revise(review.id, actor, d.orgId, { version: review.latestVersion, feedback: message, requestId, ...(longFlow ? { longFlow } : {}) }));
    } else {
      ({ runId } = await this.#deps.start(d.agentId, {
        prompt: message,
        // D9 / PLQ-414: the person who clicks runs (and pays for) the revision
        actingUserId: actor.id,
        context: followUpContext(run),
        provider,
        ...(run.model ? { model: run.model } : {}),
        idempotencyKey: `agent-decision:${d.id}:${requestId}`,
        ...(longFlow ? { longFlow } : {}),
      }));
    }
    await this.#markApplying(d, delivery, runId);
    return { delivery, revisionRunId: runId };
  }

  /**
   * PLQ-561 part 6 (D57): a workflow decision point. The workflows module starts the revision run
   * from the node (the person who clicked starts and pays for it, D9); the same request id returns
   * the same run. A refusal (e.g. 409 `workflow_run_running`) propagates and the claim is undone.
   */
  async #startWorkflowRevision(
    d: AgentDecision,
    actor: ReviewActor,
    requestId: string,
    stopRunning: boolean,
  ): Promise<{ delivery: AgentDecisionChangeDelivery; revisionRunId: null; revisionWorkflowRunId: Id }> {
    const workflows = this.#ctx.services.optional('workflows');
    if (!workflows?.startRevision || !d.workflowRunId || !d.workflowNodeId || !d.change) throw new HttpError(409, 'decision_change_unsupported', sm('decisionChangeWorkflowLater'));
    const { run } = await workflows.startRevision({
      runId: d.workflowRunId,
      nodeId: d.workflowNodeId,
      key: d.change.key,
      actingUserId: actor.id,
      via: actor.client === 'api' ? 'api' : 'app',
      requestId,
      decisionId: d.id,
      comment: d.change.text,
      stopRunning,
    });
    const { db } = this.#ctx;
    const [row] = await db<{ id: Id }[]>`
      UPDATE agent_run_decisions SET status = 'applying', change_delivery = 'workflow_revision', revision_workflow_run_id = ${run.id}, updated_at = now()
      WHERE id = ${d.id} AND status = 'change_requested' RETURNING id`;
    if (row) {
      const now = (await getDecision(db, d.id))!;
      await this.#ctx.bus.emit('agent.decision.changed', { decision: now, previousStatus: 'change_requested' }, { audience: decisionAudience(now) });
    }
    // a revision that ended before the record pointed at it
    if (run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled') await this.onWorkflowRunEnded(run.id, run.status, null);
    return { delivery: 'workflow_revision', revisionRunId: null, revisionWorkflowRunId: run.id };
  }

  /** PLQ-561 part 6: a workflow revision run ended: its decision is `applied` (succeeded) or `failed`. */
  async onWorkflowRunEnded(workflowRunId: Id, status: 'succeeded' | 'failed' | 'cancelled', error: string | null): Promise<void> {
    const ok = status === 'succeeded';
    const rows = await this.#ctx.db<{ id: Id }[]>`
      UPDATE agent_run_decisions SET status = ${ok ? 'applied' : 'failed'},
        change_error = ${ok ? null : clip(error?.trim() || `The revision run of the workflow ended: ${status}`, MAX_ERROR_CHARS)}, updated_at = now()
      WHERE revision_workflow_run_id = ${workflowRunId} AND status = 'applying' RETURNING id`;
    for (const r of rows) {
      const d = await getDecision(this.#ctx.db, r.id);
      if (d) await this.#ctx.bus.emit('agent.decision.changed', { decision: d, previousStatus: 'applying' }, { audience: decisionAudience(d) });
    }
  }

  /** is there a provider session the clicker's revision would continue (same rules as the run manager)? */
  async #sessionOf(run: AgentRunDetails, clickerId: Id, provider: string): Promise<boolean> {
    const { db } = this.#ctx;
    const key = run.context['conversationKey'];
    if (typeof key === 'string' && (await repo.findConversationSession(db, run.agentId, clickerId, key, provider))) return true;
    return Boolean(await repo.findRunSession(db, run.id, { agentId: run.agentId, executorId: clickerId, provider }));
  }

  /**
   * A revision never starts silently past the flow budget: while the flow is parked on it (or was
   * ended there) the click is refused with 409 and the person decides the budget first (the payer
   * or an admin: "Continue (+N)" / "End"). In an active flow the revision is one more run of the
   * flow (its `agent_run_long_flow` row) and parks at its next step like any other run when that
   * reaches a limit.
   */
  async #assertFlowOpen(d: AgentDecision): Promise<void> {
    const flow = await this.#deps.flowBudgets?.get(d.flowId).catch(() => null);
    if (flow?.status === 'parked') throw new HttpError(409, 'flow_budget_parked', sm('decisionChangeFlowParked'), { flowId: flow.flowId });
    if (flow?.status === 'ended') throw new HttpError(409, 'flow_budget_parked', sm('decisionChangeFlowEnded'), { flowId: flow.flowId });
  }

  /**
   * PLQ-561 PR 7 hook: the revision of a decide-and-report run joins the decision's flow with the
   * same budget, tool approval policy and "Resume after reset" choice, switched on by the clicker
   * (its payer, in an app session); no second "plan first" (the plan was the one stop at the start).
   * The flow budget counts it as a run of the flow.
   */
  async #flowOf(d: AgentDecision, runId: Id, clickerId: Id): Promise<LongFlowRequest | null> {
    const flow = await getRunLongFlow(this.#ctx.db, runId);
    if (!flow) return null;
    return {
      settings: { mode: 'decide_and_report', budget: flow.budget, toolApprovalPolicy: flow.toolApprovalPolicy, planFirstAtStart: false, resumeAfterReset: flow.resumeAfterReset },
      enabledBy: clickerId,
      via: 'app',
      flowId: d.flowId,
    };
  }

  async #markApplying(d: AgentDecision, delivery: AgentDecisionChangeDelivery, runId: Id): Promise<void> {
    const { db } = this.#ctx;
    const [row] = await db<{ id: Id }[]>`
      UPDATE agent_run_decisions SET status = 'applying', change_delivery = ${delivery}, revision_run_id = ${runId}, updated_at = now()
      WHERE id = ${d.id} AND status = 'change_requested' RETURNING id`;
    if (row) {
      const now = (await getDecision(db, d.id))!;
      await this.#ctx.bus.emit('agent.decision.changed', { decision: now, previousStatus: 'change_requested' }, { audience: decisionAudience(now) });
    }
    // a fast revision may have finished before the record pointed at it
    const run = await repo.getRun(db, runId);
    if (run && FINISHED_RUN.includes(run.status) && delivery !== 'steer') await this.#settle(runId, run.status, run.error ?? null);
  }

  // ---- after runs ------------------------------------------------------------------------------

  /** `agent.run.finished`: settle the revisions it ran, deliver the changes queued for its end. */
  async onRunFinished(runId: Id, status: RunStatus, error: string | null): Promise<void> {
    await this.#settle(runId, status, error);
    const { db } = this.#ctx;
    const queued = await db<{ id: Id }[]>`
      SELECT id FROM agent_run_decisions WHERE run_id = ${runId} AND status = 'change_requested' AND change_delivery = 'queued' ORDER BY change_at`;
    for (const q of queued) await this.#deliverQueued(q.id);
  }

  async #settle(runId: Id, status: RunStatus, error: string | null): Promise<void> {
    const ok = status === 'succeeded';
    const rows = await this.#ctx.db<{ id: Id }[]>`
      UPDATE agent_run_decisions SET status = ${ok ? 'applied' : 'failed'}, change_error = ${ok ? null : clip(error?.trim() || `The revision run ended: ${status}`, MAX_ERROR_CHARS)}, updated_at = now()
      WHERE revision_run_id = ${runId} AND status = 'applying' RETURNING id`;
    for (const r of rows) {
      const d = await getDecision(this.#ctx.db, r.id);
      if (d) await this.#ctx.bus.emit('agent.decision.changed', { decision: d, previousStatus: 'applying' }, { audience: decisionAudience(d) });
    }
  }

  /** a queued change after its run ended: the revision on the clicker's limit; a failure is recorded */
  async #deliverQueued(id: Id): Promise<void> {
    const { db, identity, log } = this.#ctx;
    const d = await getDecision(db, id);
    if (!d || d.status !== 'change_requested' || !d.change?.by) return;
    const run = await repo.getRun(db, d.runId);
    if (!run) return;
    const user = await identity.getUser(d.change.by.id).catch(() => null);
    // the click came from an app session; the person is re-checked against the run before it starts
    const actor: ReviewActor = { id: d.change.by.id, name: user?.name || user?.email || d.change.by.name, client: 'web' };
    try {
      if ((await this.#mayChange(actor.id, d, run)) !== 'ok') throw forbidden(sm('agentDecisionNotYours'));
      await this.#assertPayer(actor.id, run);
      await this.#assertFlowOpen(d);
      await this.#startRevision(d, run, actor, d.change.requestId || d.id);
    } catch (err) {
      log.warn({ err, decisionId: id }, 'agent decision: the queued change could not start');
      const message = clip(err instanceof Error ? err.message : String(err), MAX_ERROR_CHARS);
      const [row] = await db<{ id: Id }[]>`
        UPDATE agent_run_decisions SET status = 'failed', change_error = ${message}, updated_at = now() WHERE id = ${id} AND status = 'change_requested' RETURNING id`;
      const now = row ? await getDecision(db, id) : null;
      if (now) await this.#ctx.bus.emit('agent.decision.changed', { decision: now, previousStatus: 'change_requested' }, { audience: decisionAudience(now) });
    }
  }

  /** after a restart: queued changes whose run already ended, revisions that ended unnoticed */
  async sweep(): Promise<void> {
    const { db } = this.#ctx;
    const applying = await db<{ runId: Id; status: RunStatus; error: string | null }[]>`
      SELECT DISTINCT r.id AS run_id, r.status, r.error FROM agent_run_decisions d JOIN agent_runs r ON r.id = d.revision_run_id
      WHERE d.status = 'applying' AND r.status IN ('succeeded', 'failed', 'cancelled')`;
    for (const a of applying) await this.#settle(a.runId, a.status, a.error);
    // PLQ-561 part 6: workflow revision runs that ended while we were down
    const workflows = this.#ctx.services.optional('workflows');
    const wf = await db<{ revisionWorkflowRunId: Id }[]>`
      SELECT DISTINCT revision_workflow_run_id FROM agent_run_decisions WHERE status = 'applying' AND revision_workflow_run_id IS NOT NULL`;
    for (const w of wf) {
      const run = workflows ? await workflows.getRun(w.revisionWorkflowRunId).catch(() => null) : null;
      if (run && (run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled')) await this.onWorkflowRunEnded(run.id, run.status, null);
    }
    const queued = await db<{ id: Id }[]>`
      SELECT d.id FROM agent_run_decisions d JOIN agent_runs r ON r.id = d.run_id
      WHERE d.status = 'change_requested' AND r.status IN ('succeeded', 'failed', 'cancelled') ORDER BY d.change_at`;
    for (const q of queued) await this.#deliverQueued(q.id);
  }

  async #emitChanged(d: AgentDecision, previous: AgentDecisionStatus, superseded: AgentDecision | null): Promise<void> {
    const { bus, db } = this.#ctx;
    if (superseded) {
      const old = await getDecision(db, superseded.id);
      if (old) await bus.emit('agent.decision.changed', { decision: old, previousStatus: previous }, { audience: decisionAudience(old) });
      await bus.emit('agent.decision.recorded', { decision: d }, { audience: decisionAudience(d) });
      return;
    }
    await bus.emit('agent.decision.changed', { decision: d, previousStatus: previous }, { audience: decisionAudience(d) });
  }
}

function alreadyChanged(d: AgentDecision, supersededFrom: Id | null): HttpError {
  const details: AgentDecisionChangeConflict = { decisionId: supersededFrom ?? d.id, status: supersededFrom ? 'superseded' : d.status, change: d.change, supersededBy: supersededFrom ? d.id : null };
  // a record the agent replaced on its own (no person's change) only says it was replaced
  const message = d.change ? sm('decisionAlreadyChanged', { name: d.change.by?.name ?? 'someone' }) : sm('decisionSuperseded');
  return new HttpError(409, 'decision_already_changed', message, details);
}

function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === '23505');
}

/** `POST /api/agents/decisions/:id/change` */
export function registerDecisionChangeRoutes(ctx: ModuleContext, changes: DecisionChanges): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const actorOf = (req: FastifyRequest): ReviewActor => {
    const user = auth.user(req);
    return { id: user.id, name: user.name || user.email, client: user.client };
  };
  app.post('/decisions/:id/change', member, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const actor = actorOf(req);
    // refused before the body is even looked at: a token never changes a decision
    if (actor.client === 'api') throw forbidden(sm('agentDecisionAppOnly'));
    const body = changeAgentDecisionSchema.parse(req.body);
    return changes.change(id, actor, auth.org(req).id, body);
  });
}
