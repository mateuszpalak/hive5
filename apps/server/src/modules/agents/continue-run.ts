import { randomUUID } from 'node:crypto';
import {
  CONTINUABLE_RUN_STATUSES,
  continueRunBodySchema,
  continueRunMode,
  parseDeviceWorkspace,
  resolveRunPayer,
  resumeWindowEndsAt,
  type AgentRunContext,
  type ContinueRunMode,
  type ContinueRunPreview,
  type ContinueRunRequest,
  type ContinueRunResponse,
  type Id,
  type ReleaseRunResponse,
  type RunContinuation,
} from '@hive/contracts';
import { z } from 'zod';
import { conflict, forbidden, notFound, sm, type ModuleContext } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { activityFromEvents, type ActivityEvent } from './activity.ts';
import * as repo from './repo.ts';
import { followUpContext, type ResultReviews, type ReviewActor, type ReviseRequest } from './reviews.ts';
import type { AgentRunDetails } from './types.ts';

/**
 * PLQ-612 (D67, PLQ-605 a1 d1 f1 g1): "Add an instruction" to a finished run. The continuation is
 * a new run linked to its source (`context.continuation`); `continueRunMode` (contracts) decides
 * how it runs. The caller always runs and pays for it (D9): the source's payer continues on the
 * same device, folder and (when it still exists) provider session; anyone else who may read the
 * run gets a new session with the context on their own devices (D60 c1). A run with an open
 * result review is continued through "Revise" (D28).
 */

const MAX_SUMMARY_CHARS = 2_000;
const MAX_CHANGED_FILES = 30;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export interface ContinueRunDeps {
  start(request: ReviseRequest): Promise<{ runId: Id }>;
  reviews: Pick<ResultReviews, 'openFor' | 'revise'>;
}

/** Files the source run created, edited or deleted (from its activity rows), in order, without repeats. */
export function changedFiles(rows: readonly { verb: string; object: string | null }[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if ((r.verb === 'edited' || r.verb === 'created' || r.verb === 'deleted') && r.object && !out.includes(r.object)) out.push(r.object);
  }
  return out;
}

/** The prompt of a continuation in a new session: what happened before, then the person's instruction. */
export function continuationPrompt(input: {
  text: string;
  by: string;
  source: Pick<AgentRunDetails, 'id' | 'prompt' | 'result' | 'error' | 'status'>;
  files: readonly string[];
  sameSession: boolean;
}): string {
  if (input.sameSession) return input.text;
  const { source } = input;
  const lines = [
    `${input.by} continues an earlier run (${source.id}). Its session is not available here, so this is a new session; here is the context:`,
    `- Original instruction: ${clip(source.prompt.trim(), MAX_SUMMARY_CHARS)}`,
    `- How it ended: ${source.status}${source.status !== 'succeeded' && source.error?.trim() ? ` (${clip(source.error.trim(), 300)})` : ''}`,
    `- Result: ${source.result?.trim() ? clip(source.result.trim(), MAX_SUMMARY_CHARS) : '(none recorded)'}`,
  ];
  if (input.files.length) {
    const shown = input.files.slice(0, MAX_CHANGED_FILES);
    lines.push(`- Files it changed: ${shown.join(', ')}${input.files.length > shown.length ? ` and ${input.files.length - shown.length} more` : ''}`);
  }
  lines.push('', 'Check the current state of the files before you rely on this summary: they may have changed since.', '', 'New instruction:', input.text);
  return lines.join('\n');
}

/**
 * The context of the continuation. The payer keeps the source's device and resumed session
 * (`followUpContext`, unless they asked for `fresh`); anyone else gets the same task / conversation
 * without the source's device, session or conversation session: their run goes to their own devices.
 */
export function continuationContext(source: Pick<AgentRunDetails, 'id' | 'context' | 'runner'>, opts: { keepPlace: boolean; continuation: RunContinuation }): AgentRunContext {
  // e1: a continued workflow step is a run outside the workflow (the flow has moved on); it waits
  // for a device like any chat run (D60 a1, 30 min), not like a workflow step
  const { workflowRunId: _flow, ...followUp } = followUpContext(source);
  if (opts.keepPlace) return { ...followUp, continuation: opts.continuation };
  const { runnerTarget: _device, resumeRunId: _session, conversationKey: _conversation, ...rest } = followUp;
  return { ...rest, continuation: opts.continuation };
}

export function createRunContinuation(ctx: ModuleContext, deps: ContinueRunDeps) {
  const { db } = ctx;
  const access = createRunAccess(ctx);

  /**
   * PLQ-617 (D67 c1): until when the session stays (null: no window recorded, i.e. an older device
   * or a server run, where the old rule applies); a past end means it is over.
   */
  async function windowOf(run: AgentRunDetails): Promise<{ recorded: boolean; endsAt: Date | null }> {
    const w = await repo.getResumeWindow(db, run.id);
    if (!w?.windowMs) return { recorded: false, endsAt: null };
    const end = resumeWindowEndsAt(w);
    return { recorded: true, endsAt: end && end.getTime() > Date.now() ? end : null };
  }

  /** the payer's provider session of the source, as the run manager would resume it */
  async function sessionExists(run: AgentRunDetails, payerId: Id): Promise<boolean> {
    // PLQ-617: a run with a resume window keeps its session only until the window ends ("End")
    const window = await windowOf(run);
    if (window.recorded && !window.endsAt) return false;
    const provider = run.provider || 'claude';
    const key = run.context['conversationKey'];
    if (typeof key === 'string' && (await repo.findConversationSession(db, run.agentId, payerId, key, provider))) return true;
    return Boolean(await repo.findRunSession(db, run.id, { agentId: run.agentId, executorId: payerId, provider }));
  }

  /** a server worktree, or (PLQ-572) the device repository a device run's review is kept for */
  const reviewCwd = (run: AgentRunDetails) => (run.cwd && run.runner.startsWith('device:') === Boolean(parseDeviceWorkspace(run.cwd)) ? run.cwd : null);

  /** the readable source run and how a continuation by `actor` would go (`null` mode: still working) */
  async function plan(runId: Id, actor: ReviewActor, fresh: boolean) {
    if (actor.client === 'api') throw forbidden(sm('runContinueAppOnly'));
    const source = await repo.getRun(db, runId);
    // until PLQ-607: whoever may read the run may continue it (D11: a DM run only its members)
    if (!source || !(await access.canRead(actor.id, source))) throw notFound(sm('runNotFound'));
    const payerId = resolveRunPayer(source).userId;
    const isPayer = actor.id === payerId;
    if (!(CONTINUABLE_RUN_STATUSES as readonly string[]).includes(source.status)) return { source, payerId, isPayer, review: null, mode: null };
    const cwd = reviewCwd(source);
    const review = cwd ? await deps.reviews.openFor(source.orgId, cwd) : null;
    const mode: ContinueRunMode = continueRunMode({
      callerId: actor.id,
      payerId,
      openReview: Boolean(review?.latestVersion),
      fresh,
      sessionExists: isPayer && !fresh && !review?.latestVersion ? await sessionExists(source, payerId) : false,
    });
    return { source, payerId, isPayer, review, mode };
  }

  /** PLQ-613: what "Add an instruction" would do now, for the run page (nothing is started) */
  async function preview(runId: Id, actor: ReviewActor): Promise<ContinueRunPreview> {
    const { source, isPayer, mode } = await plan(runId, actor, false);
    const open = mode ? (await windowOf(source)).endsAt : null;
    const channelId = source.context['channelId'];
    const channel =
      typeof channelId === 'string' && channelId
        ? await ctx.services
            .optional('chat')
            ?.getChannel(channelId)
            .catch(() => null)
        : null;
    return {
      runId: source.id,
      mode,
      payer: isPayer,
      outsideWorkflow: typeof source.context['workflowRunId'] === 'string',
      direct: channel?.kind === 'dm' || channel?.kind === 'group_dm',
      // PLQ-617: the window matters for the payer's same session; others always get a new one
      windowEndsAt: isPayer && open ? open.toISOString() : null,
      waiting: Boolean(open && source.context.waitForMe),
      canEnd: isPayer && Boolean(open),
    };
  }

  /**
   * PLQ-617 (D67 c1): "End": the run's resume window ends now. Only its payer (the session runs on
   * their device and account); the device saves a kept worktree on its ref and removes it. "End"
   * never accepts a result review (f1).
   */
  async function release(runId: Id, actor: ReviewActor): Promise<ReleaseRunResponse> {
    if (actor.client === 'api') throw forbidden(sm('runContinueAppOnly'));
    const source = await repo.getRun(db, runId);
    if (!source || !(await access.canRead(actor.id, source))) throw notFound(sm('runNotFound'));
    if (resolveRunPayer(source).userId !== actor.id) throw forbidden(sm('runEndOnlyPayer'));
    if (!(CONTINUABLE_RUN_STATUSES as readonly string[]).includes(source.status) || !(await windowOf(source)).endsAt) throw conflict(sm('runEndNoWindow'));
    if (!(await repo.releaseResumeWindow(db, source.id))) throw conflict(sm('runEndNoWindow'));
    const deviceId = source.runner.startsWith('device:') ? source.runner.slice('device:'.length) : null;
    const deviceNotified = deviceId ? (ctx.services.optional('runners')?.releaseRun?.(deviceId, source.id) ?? false) : false;
    await ctx.audit({ orgId: source.orgId, actor: { kind: 'user', id: actor.id }, action: 'agent.run.released', target: source.id, data: { deviceNotified } });
    return { runId: source.id, deviceNotified };
  }

  async function continueRun(runId: Id, actor: ReviewActor, body: ContinueRunRequest): Promise<ContinueRunResponse> {
    const fresh = body.fresh === true;
    const { source, isPayer, review, mode } = await plan(runId, actor, fresh);
    if (!mode) throw conflict(sm('runContinueStillWorking'));
    const requestId = body.requestId ?? randomUUID();

    let newRunId: Id;
    if (mode === 'revise' && review?.latestVersion) {
      // f1 (D28): the instruction is "Revise" feedback; the next version needs a new acceptance
      ({ runId: newRunId } = await deps.reviews.revise(review.id, actor, source.orgId, { version: review.latestVersion, feedback: body.text, requestId }));
    } else {
      const sameSession = mode === 'same_session';
      const rows = sameSession
        ? []
        : activityFromEvents(
            source.id,
            (await repo.listRunEvents(db, source.id)).map((e) => ({ seq: e.seq, data: e.data as ActivityEvent, createdAt: e.createdAt })),
            { cwd: source.cwd },
          );
      ({ runId: newRunId } = await deps.start({
        agentId: source.agentId,
        // D9: the person who continues runs (and pays for) the continuation
        actingUserId: actor.id,
        prompt: continuationPrompt({ text: body.text, by: actor.name, source, files: changedFiles(rows), sameSession }),
        context: continuationContext(source, { keepPlace: isPayer && !fresh, continuation: { runId: source.id, session: sameSession ? 'same' : 'new' } }),
        idempotencyKey: `run-continue:${source.id}:${actor.id}:${requestId}`,
        // PLQ-617: the continuation waits for the person like the run it continues
        ...(source.context.waitForMe ? { waitForMe: true } : {}),
      }));
      // PLQ-617: the continuation took the session (and a kept worktree) over: the source no longer waits
      if (sameSession) await repo.releaseResumeWindow(db, source.id);
    }
    await ctx.audit({ orgId: source.orgId, actor: { kind: 'user', id: actor.id }, action: 'agent.run.continued', target: source.id, data: { runId: newRunId, mode } });
    const run = await repo.getRun(db, newRunId);
    if (!run) throw notFound(sm('runNotFound'));
    return { run, mode, continuesRunId: source.id };
  }

  return { continueRun, preview, release };
}

/**
 * `POST /api/agents/runs/:runId/continue {text, requestId?, fresh?}` and (PLQ-613) `GET` of the same
 * path: how it would go (signed-in people in the app)
 */
export function registerContinueRunRoutes(ctx: ModuleContext, continuation: ReturnType<typeof createRunContinuation>): void {
  const { app, auth } = ctx;
  app.get('/runs/:runId/continue', { preHandler: auth.requireUser }, async (req) => {
    const { runId } = z.object({ runId: z.string().uuid('Invalid identifier') }).parse(req.params);
    const user = auth.user(req);
    if (user.client === 'api') throw forbidden(sm('runContinueAppOnly'));
    return continuation.preview(runId, { id: user.id, name: user.name || user.email, client: user.client });
  });
  // PLQ-617 (D67 c1): "End": the run's resume window ends now
  app.post('/runs/:runId/release', { preHandler: auth.requireUser }, async (req) => {
    const { runId } = z.object({ runId: z.string().uuid('Invalid identifier') }).parse(req.params);
    const user = auth.user(req);
    if (user.client === 'api') throw forbidden(sm('runContinueAppOnly'));
    return continuation.release(runId, { id: user.id, name: user.name || user.email, client: user.client });
  });
  app.post('/runs/:runId/continue', { preHandler: auth.requireUser }, async (req, reply) => {
    const { runId } = z.object({ runId: z.string().uuid('Invalid identifier') }).parse(req.params);
    const user = auth.user(req);
    // refused before the body is looked at: a token never continues a run
    if (user.client === 'api') throw forbidden(sm('runContinueAppOnly'));
    const body = continueRunBodySchema.parse(req.body);
    const out = await continuation.continueRun(runId, { id: user.id, name: user.name || user.email, client: user.client }, body);
    return reply.status(201).send(out);
  });
}
