import type {
  ConfirmDecisionResponse,
  FlowDecisionsResponse,
  RunDecisionsResponse,
  AgentApprovalsResponse,
  AgentDetailResponse,
  AgentResponse,
  AgentRunDetailResponse,
  AgentRunResponse,
  AgentRunsResponse,
  AgentsResponse,
  AgentsRuntimeResponse,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { approvalRisk, reviewLineOfRun, roleAtLeast, summarizeActivity, type AgentRunContext, type Id, type OrgRole } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../sdk.ts';
import { activityFromEvents, type ActivityEvent } from './activity.ts';
import { getRunLongFlow, listDecisions } from './decide-and-report.ts';
import type { DecisionReport } from './decision-report.ts';
import { createRunAccess, redactRun } from './access.ts';
import { agentOwnerId, capabilitiesFor, describeRestrictions, invocationPolicyOf } from './policy.ts';
import { lastDays, runTotals, usageReport } from './usage.ts';
import { redactApproval, type ApprovalCenter } from './approvals.ts';
import { pickerOptions } from './catalog.ts';
import type { ProvidersServiceImpl } from './providers.ts';
import * as repo from './repo.ts';
import type { DiffComments } from './diff-comments.ts';
import type { RunManager } from './runner.ts';
import type { createAgentsService } from './service.ts';
import { agentPatchSchema, decideApprovalBodySchema, loginCompleteBodySchema, startRunBodySchema, type AgentDetails, type AgentPatch } from './types.ts';
import { guardSettingsOf } from './guards.ts';
import { saveRejectionLesson, type LessonScope } from './lessons.ts';
import { lessonNotifier } from './learning.ts';
import type { PermissionRules } from './permission-rules.ts';

type Service = ReturnType<typeof createAgentsService>;

/** Stable JSON (sorted keys) for comparing settings objects. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Which owner-only safeguards a PATCH actually changes (the form re-sends unchanged values). */
export function safeguardChanges(agent: AgentDetails, patch: AgentPatch): { ownerId: boolean; invocationPolicy: boolean; guards: boolean; disabled: boolean } {
  return {
    ownerId: patch.ownerId !== undefined && patch.ownerId !== agentOwnerId(agent),
    invocationPolicy:
      patch.invocationPolicy !== undefined && stable(invocationPolicyOf({ invocationPolicy: patch.invocationPolicy as AgentDetails['invocationPolicy'] })) !== stable(invocationPolicyOf(agent)),
    guards: patch.guards !== undefined && stable(guardSettingsOf(patch.guards)) !== stable(guardSettingsOf(agent.guards)),
    disabled: patch.disabled !== undefined && patch.disabled !== Boolean(agent.disabledAt),
  };
}

const idParam = (key: string) => z.object({ [key]: z.string().uuid('Invalid identifier') });
const providerParam = z.object({ provider: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/) });

export function registerRoutes(
  ctx: ModuleContext,
  deps: {
    service: Service;
    runs: RunManager;
    approvals: ApprovalCenter;
    providers: ProvidersServiceImpl;
    rules: PermissionRules;
    comments: Pick<DiffComments, 'hasWorktree'>;
    decisionReport: DecisionReport;
  },
): void {
  const { app, auth, db } = ctx;
  const { service, runs, approvals, providers, rules, comments, decisionReport } = deps;
  const member = { preHandler: auth.requireOrgRole('member') };
  const signedIn = { preHandler: auth.requireUser };
  const access = createRunAccess(ctx);
  /**
   * over-fetch so that filtering out runs the viewer may not see still fills a page; runs they see
   * without being a participant come without their content (PLQ-607, `privateView`)
   */
  const visibleRuns = async (userId: Id, role: Parameters<typeof access.filter>[2], filter: Parameters<typeof repo.listRuns>[1]) => {
    const limit = filter.limit ?? 30;
    const rows = await repo.listRuns(db, { ...filter, limit: Math.min(limit * 4, 200) });
    const seen = (await access.levels(userId, rows, role)).slice(0, limit);
    return repo.withPayers(
      db,
      seen.map(({ run, level }) => (level === 'content' ? run : redactRun(run, level))),
    );
  };

  /** PLQ-607: a status line a run set (`set_status`) is part of its work: only who may read that run sees it */
  const withVisibleStatusLines = <A extends { statusLine?: { runId: Id | null } | null }>(agents: A[], userId: Id, role: OrgRole | null): Promise<A[]> =>
    Promise.all(
      agents.map(async (a) => {
        const runId = a.statusLine?.runId;
        if (!runId) return a;
        const run = await repo.getRun(db, runId);
        return run && (await access.canRead(userId, run, role)) ? a : { ...a, statusLine: null };
      }),
    );

  /** Load an agent and check the caller belongs to its org. */
  async function agentFor(req: FastifyRequest, viewer = true): Promise<{ agent: AgentDetails; role: Awaited<ReturnType<typeof auth.assertOrgRole>> }> {
    const { agentId } = idParam('agentId').parse(req.params) as { agentId: Id };
    const user = auth.user(req);
    const agent = await repo.getAgent(db, agentId, viewer ? user.id : undefined);
    if (!agent || agent.archivedAt) throw notFound(sm('agentNotFound'));
    const role = await auth.getOrgRole(user.id, agent.orgId);
    if (!role) throw notFound(sm('agentNotFound'));
    return { agent, role };
  }

  /** a run whose content the caller may read (PLQ-607: its participants), else 404 */
  async function runFor(req: FastifyRequest) {
    const found = await runSeenBy(req);
    if (found.level !== 'content') throw notFound(sm('runNotFound'));
    return found;
  }

  /** a run the caller may see at all, with what they may see of it (content or a private view) */
  async function runSeenBy(req: FastifyRequest) {
    const { runId } = idParam('runId').parse(req.params) as { runId: Id };
    const user = auth.user(req);
    const run = await repo.getRun(db, runId);
    if (!run) throw notFound(sm('runNotFound'));
    const role = await auth.getOrgRole(user.id, run.orgId);
    const level = role ? await access.level(user.id, run, role) : 'none';
    if (!role || level === 'none') throw notFound(sm('runNotFound'));
    return { run, role, user, level };
  }

  const canEdit = (agent: AgentDetails, userId: Id, role: string) => agent.authorId === userId || agentOwnerId(agent) === userId || roleAtLeast(role as 'member', 'admin');
  /** PLAN §15.1 p.8: usage (cost) of an agent is visible to its owner and admins */
  const canSeeUsage = (agent: AgentDetails, userId: Id, role: string) => agentOwnerId(agent) === userId || roleAtLeast(role as 'member', 'admin');
  /** PLQ-609: `?projectId=<uuid>` = runs of that project, `none` = runs without a project, absent = all */
  const runProjectFilter = z.union([z.literal('none'), z.string().uuid('Invalid identifier')]).optional();
  const daysQuery = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });

  // ---- agents ----------------------------------------------------------------------------------

  app.get('/', member, async (req) => {
    const org = auth.org(req);
    const userId = auth.user(req).id;
    return { agents: await withVisibleStatusLines(await repo.listAgents(db, org.id, userId), userId, org.role) } satisfies AgentsResponse;
  });

  app.post('/', member, async (req, reply) => {
    const org = auth.org(req);
    const agent = await service.createAgent(org.id, req.body as never, auth.user(req).id);
    return reply.status(201).send({ agent } satisfies AgentResponse);
  });

  app.get('/options', member, async (req) => {
    const org = auth.org(req);
    const [skills, apps, providerList] = await Promise.all([pickerOptions(ctx, org.id, 'skill'), pickerOptions(ctx, org.id, 'app'), providers.infoForOrg(org.id)]);
    return { skills, apps, providers: providerList };
  });

  app.get('/:agentId', signedIn, async (req) => {
    const { agent, role } = await agentFor(req);
    const userId = auth.user(req).id;
    const recentRuns = await visibleRuns(userId, role, { agentId: agent.id, limit: 10 });
    const usage30d = canSeeUsage(agent, userId, role) ? await service.usage.totals({ orgId: agent.orgId, agentId: agent.id, ...lastDays(30) }) : null;
    const [shown] = await withVisibleStatusLines([agent], userId, role);
    return { agent: { ...(shown ?? agent), usage30d }, runs: recentRuns } satisfies AgentDetailResponse;
  });

  /** PLAN §15.1 p.8: usage of the agent per day and per run (owner and admins) */
  app.get('/:agentId/usage', signedIn, async (req) => {
    const { agent, role } = await agentFor(req, false);
    const user = auth.user(req);
    if (!canSeeUsage(agent, user.id, role)) throw forbidden(sm('agentUsageVisibleOwnerAdmins'));
    const { days } = daysQuery.parse(req.query);
    const range = lastDays(days);
    const report = await usageReport(db, { orgId: agent.orgId, agentId: agent.id, ...range }, { topAgents: 1 });
    const rows = await db<{ runId: Id; prompt: string; status: string; startedAt: string; trigger: string | null; orgId: Id; actingUserId: Id; executorUserId: Id | null; context: AgentRunContext }[]>`
      SELECT r.id AS run_id, left(coalesce(r.context ->> 'runTitle', r.prompt), 200) AS prompt, r.status, r.started_at, r.provenance ->> 'kind' AS trigger,
             r.org_id, r.acting_user_id, r.executor_user_id, r.context
      FROM agent_runs r
      WHERE r.agent_id = ${agent.id} AND EXISTS (SELECT 1 FROM agent_turn_usage u WHERE u.run_id = r.id AND u.created_at >= ${range.from} AND u.created_at < ${range.to})
      ORDER BY r.started_at DESC LIMIT 50`;
    const totals = await runTotals(
      db,
      rows.map((r) => r.runId),
    );
    // the owner sees the cost of every run, but the prompt only of runs they may open (a manual
    // run or a DM of another member with the agent stays private to that member)
    const readable = new Set((await access.filter(user.id, rows, role)).map((r) => r.runId));
    // PLQ-414: whose limit paid for each run (cost is visible to the owner / admins anyway)
    const paid = await repo.withPayers(db, rows);
    const perRun = paid.map(({ orgId: _o, actingUserId: _a, executorUserId: _e, context: _c, ...r }) => ({
      ...r,
      prompt: readable.has(r.runId) ? r.prompt : '',
      private: !readable.has(r.runId),
      totals: totals.get(r.runId)!,
    }));
    return { ...report, perRun };
  });

  app.patch('/:agentId', signedIn, async (req) => {
    const { agent, role } = await agentFor(req, false);
    const userId = auth.user(req).id;
    if (!canEdit(agent, userId, role)) throw forbidden(sm('agentEditedAuthorAdmin'));
    const body = agentPatchSchema.parse(req.body ?? {});
    // safeguards (PLAN §15.1 p.3, p.4) belong to the owner: the author of an agent handed over to
    // someone else edits its prompt and tools, not who may call it or whether it is on
    const admin = roleAtLeast(role, 'admin');
    const isOwner = agentOwnerId(agent) === userId;
    const changed = safeguardChanges(agent, body);
    if (changed.ownerId && !admin && !isOwner) throw forbidden(sm('onlyCurrentOwnerHandingAgentOver'));
    if ((changed.invocationPolicy || changed.guards || changed.disabled) && !admin && !isOwner) {
      throw forbidden(sm('onlyAgentOwnerAdminChangeWho'));
    }
    return { agent: await service.updateAgent(agent.id, req.body as never, userId) };
  });

  app.delete('/:agentId', signedIn, async (req, reply) => {
    const { agent, role } = await agentFor(req, false);
    if (!canEdit(agent, auth.user(req).id, role)) throw forbidden(sm('agentDeletedAuthorAdmin'));
    await service.archiveAgent(agent.id);
    return reply.status(204).send();
  });

  app.post('/:agentId/seen', signedIn, async (req) => {
    const { agent } = await agentFor(req, false);
    await repo.markSeen(db, agent.id, auth.user(req).id);
    return { agent: await repo.getAgent(db, agent.id, auth.user(req).id) };
  });

  // ---- runs ------------------------------------------------------------------------------------

  app.post('/:agentId/runs', signedIn, async (req, reply) => {
    const { agent } = await agentFor(req, false);
    const body = startRunBodySchema.parse(req.body);
    const user = auth.user(req);
    const handle = await service.runAgent(agent.id, {
      prompt: body.prompt,
      actingUserId: user.id,
      context: {
        ...(body.projectId ? { projectId: body.projectId } : {}),
        ...(body.taskId ? { taskId: body.taskId } : {}),
        ...(body.repoId ? { repoId: body.repoId } : {}),
        ...(body.conversationKey ? { conversationKey: body.conversationKey } : {}),
        ...(body.planFirst ? { planFirst: true } : {}),
        trigger: 'manual',
        ...(body.autonomyLevel ? { autonomyLevel: body.autonomyLevel } : {}),
      },
      ...(body.model ? { model: body.model } : {}),
      ...(body.runnerTarget ? { runnerTarget: body.runnerTarget } : {}),
      // PLQ-561 (D57): the run manager checks who may switch it on (payer or admin, app session)
      ...(body.longFlow ? { longFlow: { settings: body.longFlow, enabledBy: user.id, via: user.client === 'api' ? ('api' as const) : ('app' as const) } } : {}),
      ...(body.waitForMe ? { waitForMe: true } : {}),
    });
    const run = await repo.getRun(db, handle.runId);
    if (!run) throw notFound(sm('runNotFound'));
    return reply.status(201).send({ run } satisfies AgentRunResponse);
  });

  app.get('/:agentId/runs', signedIn, async (req) => {
    const { agent, role } = await agentFor(req, false);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), before: z.string().datetime({ offset: true }).optional(), projectId: runProjectFilter }).parse(req.query);
    return {
      runs: await visibleRuns(auth.user(req).id, role, { agentId: agent.id, limit: q.limit, ...(q.before ? { before: q.before } : {}), ...(q.projectId ? { projectId: q.projectId } : {}) }),
    } satisfies AgentRunsResponse;
  });

  /** usage sum: the viewer's own turns, or the org (admins, `scope=org`) (dashboard and settings) */
  app.get('/usage', member, async (req) => {
    const org = auth.org(req);
    const q = daysQuery.extend({ scope: z.enum(['mine', 'org']).default('mine') }).parse(req.query);
    const orgScope = q.scope === 'org' && roleAtLeast(org.role, 'admin');
    const report = await usageReport(db, { orgId: org.id, ...(orgScope ? {} : { userId: auth.user(req).id }), ...lastDays(q.days) });
    return { ...report, scope: orgScope ? 'org' : 'mine' };
  });

  app.get('/runs', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ mine: z.enum(['0', '1']).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), projectId: runProjectFilter }).parse(req.query);
    const userId = auth.user(req).id;
    return {
      runs: await visibleRuns(userId, org.role, { orgId: org.id, limit: q.limit, ...(q.mine === '1' ? { actingUserId: userId } : {}), ...(q.projectId ? { projectId: q.projectId } : {}) }),
    } satisfies AgentRunsResponse;
  });

  /**
   * D80: the runs the viewer pays for that are still active (queued, running, blocked, waiting for a
   * device), with their worktree (`cwd`, `branch`, `repoName`): the Agents section of the sidebar
   * groups them by the device they run on. Same visibility as every run list (D11: a DM run's
   * content only for its members; others get the redacted run).
   */
  app.get('/runs/active', member, async (req) => {
    const org = auth.org(req);
    const userId = auth.user(req).id;
    const rows = await repo.listActiveRunsOfPayer(db, { orgId: org.id, userId });
    const seen = await access.levels(userId, rows, org.role);
    return {
      runs: await repo.withPayers(
        db,
        seen.map(({ run, level }) => (level === 'content' ? run : redactRun(run, level))),
      ),
    } satisfies AgentRunsResponse;
  });

  /**
   * Idea W1: one-line summaries ("5 steps · Files, Terminal · 12 s") of the runs behind agent
   * replies on a chat page. Steps and tools only for those who may read the run (access.ts, its
   * participants); a reader of the channel who is not one gets "worked 12 s" without the steps
   * (`private: true`, PLQ-607 b1); runs the viewer may not see at all are left out.
   */
  app.get('/runs/summaries', member, async (req) => {
    const q = z.object({ ids: z.string().max(40 * 60) }).parse(req.query);
    const ids = [
      ...new Set(
        q.ids
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    if (ids.length > 50 || ids.some((id) => !z.string().uuid().safeParse(id).success)) throw badRequest(sm('invalidListRuns'));
    const org = auth.org(req);
    const userId = auth.user(req).id;
    const inOrg = (await repo.getRuns(db, ids)).filter((r) => r.orgId === org.id);
    const seen = await access.levels(userId, inOrg, org.role);
    const visible = seen.filter((s) => s.level === 'content').map((s) => s.run);
    const events = await repo.listSummaryEvents(
      db,
      visible.map((r) => r.id),
    );
    const privateSummaries = seen
      .filter((s) => s.level !== 'content')
      .map(({ run }) => ({ ...summarizeActivity([], { id: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt }), private: true }));
    const readable = visible.map((run) => {
      const rows = activityFromEvents(
        run.id,
        (events.get(run.id) ?? []).map((e) => ({ seq: e.seq, data: e.data as ActivityEvent, createdAt: e.createdAt })),
        { cwd: run.cwd },
      );
      const summary = summarizeActivity(rows, { id: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt });
      // PLQ-542 (D52): a code review run gets its models and findings count (the chat card)
      const review = reviewLineOfRun(run);
      return review ? { ...summary, review } : summary;
    });
    return { summaries: [...readable, ...privateSummaries] };
  });

  /**
   * PLQ-561 (D57): the run's decision mode, its long-flow settings and its agent decisions. Same
   * visibility as the run's content (D11: a DM's run only for its members, admins included).
   */
  app.get('/runs/:runId/decisions', signedIn, async (req) => {
    const { run, role, user } = await runFor(req);
    const [longFlow, decisions] = await Promise.all([getRunLongFlow(db, run.id), listDecisions(db, { runId: run.id })]);
    const actionable = await decisionReport.actionable(decisions, { userId: user.id, role });
    return { decisionMode: longFlow ? 'decide_and_report' : 'ask', longFlow, decisions, actionable } satisfies RunDecisionsResponse;
  });

  /** PLQ-561 PR 3: the decisions of a flow (the Inbox item), only those on runs the viewer may read (D11) */
  app.get('/flows/:flowId/decisions', member, async (req) => {
    const { flowId } = idParam('flowId').parse(req.params) as { flowId: Id };
    const org = auth.org(req);
    const res = await decisionReport.flowDecisions(org.id, flowId, { userId: auth.user(req).id, role: org.role });
    return { flowId, ...res } satisfies FlowDecisionsResponse;
  });

  /** PLQ-561 PR 3: "OK, keep it" on an agent decision (app session only, idempotent; 409 when someone changed it) */
  app.post('/decisions/:id/confirm', member, async (req) => {
    const { id } = idParam('id').parse(req.params) as { id: Id };
    const org = auth.org(req);
    return { decision: await decisionReport.confirm({ id, orgId: org.id, user: auth.user(req), role: org.role }) } satisfies ConfirmDecisionResponse;
  });

  app.get('/runs/:runId', signedIn, async (req) => {
    const { run, level, role } = await runSeenBy(req);
    // PLQ-607: someone who may see the run but not its content gets its status (and, admins and the
    // agent's owner, its error and usage): no events, approvals, restrictions or worktree
    if (level !== 'content') {
      const [agent, [withPayer]] = await Promise.all([repo.getAgent(db, run.agentId, auth.user(req).id), repo.withPayers(db, [run])]);
      const [shown] = agent ? await withVisibleStatusLines([agent], auth.user(req).id, role) : [null];
      return {
        run: redactRun(withPayer ?? run, level),
        agent: shown ?? null,
        events: [],
        approvals: [],
        live: runs.get(run.id)?.finished === false,
      } satisfies AgentRunDetailResponse;
    }
    const q = z.object({ after: z.coerce.number().int().min(-1).default(-1) }).parse(req.query);
    const [events, agent, pending] = await Promise.all([
      repo.listRunEvents(db, run.id, q.after),
      repo.getAgent(db, run.agentId, auth.user(req).id),
      repo.listApprovals(db, { orgId: run.orgId, runId: run.id, status: 'pending' }),
    ]);
    const restrictions = describeRestrictions(capabilitiesFor(run.provenance, run.actingUserId));
    const [withPayer] = await repo.withPayers(db, [run]);
    const [shown] = agent ? await withVisibleStatusLines([agent], auth.user(req).id, role) : [null];
    return {
      run: withPayer ?? run,
      agent: shown ?? null,
      events,
      approvals: pending,
      live: runs.get(run.id)?.finished === false,
      restrictions,
      worktree: comments.hasWorktree(run),
    } satisfies AgentRunDetailResponse;
  });

  /** PLAN §15.1 p.13: readable activity rows (live updates: `agent.activity.row`) */
  app.get('/runs/:runId/activity', signedIn, async (req) => {
    const { run } = await runFor(req);
    const events = await repo.listRunEvents(db, run.id);
    return {
      rows: activityFromEvents(
        run.id,
        events.map((e) => ({ seq: e.seq, data: e.data as ActivityEvent, createdAt: e.createdAt })),
        { cwd: run.cwd },
      ),
    };
  });

  /**
   * PLAN §15.1 p.8: per-turn usage of a run: its owner, the payer, the agent owner, admins. Usage
   * and cost only (no content), so it does not need read access to the run (PLQ-414: admins see
   * the cost of other people's private DM runs, not what was said there).
   */
  app.get('/runs/:runId/usage', signedIn, async (req) => {
    const { runId } = idParam('runId').parse(req.params) as { runId: Id };
    const user = auth.user(req);
    const run = await repo.getRun(db, runId);
    const role = run ? await auth.getOrgRole(user.id, run.orgId) : null;
    if (!run || !role) throw notFound(sm('runNotFound'));
    const agent = await repo.getAgent(db, run.agentId);
    const allowed = run.actingUserId === user.id || run.executorUserId === user.id || roleAtLeast(role, 'admin') || (agent !== null && agentOwnerId(agent) === user.id);
    if (!allowed) throw notFound(sm('runNotFound'));
    return service.usage.runUsage(run.id);
  });

  app.post('/runs/:runId/cancel', signedIn, async (req) => {
    // an admin stops a run without reading it (PLQ-607: admins see usage and status, not content)
    const { run, role, user } = await runSeenBy(req);
    // the executor of a handed-off run may stop work on their account at any time (PLAN §5a)
    if (run.actingUserId !== user.id && run.executorUserId !== user.id && !roleAtLeast(role, 'admin')) {
      throw forbidden(sm('runCancelledPersonWhoStartedExecutor'));
    }
    const cancelled = await runs.cancel(run.id, `Cancelled by ${user.name || user.email}`);
    if (!cancelled) throw badRequest(sm('runAlreadyEnded'));
    return { ok: true };
  });

  // ---- runtimes / device runners (PLAN §4a, §4b) ----------------------------------------------

  /**
   * where server runs execute right now: hive5-core daemon, in-process SDK, or nowhere (core
   * required but down), and whether they get an OS sandbox (PLQ-556, D53: the UI warns when not)
   */
  app.get('/runtime', signedIn, async (): Promise<AgentsRuntimeResponse> => {
    const [server, sandbox] = await Promise.all([runs.serverRuntime(), runs.serverSandbox()]);
    return { server, sandbox, serverAgents: runs.serverAgents };
  });

  const assertRunOwner = (run: { actingUserId: Id }, user: { id: Id }, role: string) => {
    if (run.actingUserId !== user.id && !roleAtLeast(role as 'member', 'admin')) throw forbidden(sm('decisionBelongsPersonWhoStartedRun'));
  };

  app.post('/runs/:runId/resume', signedIn, async (req) => {
    const { run, role, user } = await runFor(req);
    assertRunOwner(run, user, role);
    const started = await runs.resume(run.id);
    if (!started) throw badRequest(sm('deviceStillOfflineStartHive5App'));
    return { run: await repo.getRun(db, run.id) };
  });

  app.post('/runs/:runId/move-to-server', signedIn, async (req) => {
    const { run, role, user } = await runFor(req);
    assertRunOwner(run, user, role);
    await runs.moveToServer(run.id);
    return { run: await repo.getRun(db, run.id) };
  });

  app.post('/runs/:runId/steer', signedIn, async (req) => {
    const { run, user } = await runFor(req);
    if (run.actingUserId !== user.id) throw forbidden(sm('onlyPersonWhoStartedRunSteer'));
    const { text } = z.object({ text: z.string().trim().min(1).max(20_000) }).parse(req.body);
    await runs.steer(run.id, text, { id: user.id, name: user.name || user.email });
    return { ok: true };
  });

  // ---- approvals -------------------------------------------------------------------------------

  /** runs of these approvals whose content the viewer may read (participants, DM members, shared) */
  const readableApprovalRuns = async (userId: Id, rows: { runId: Id; actingUserId: Id }[], role: OrgRole): Promise<Set<Id>> => {
    const others = [...new Set(rows.filter((a) => a.actingUserId !== userId).map((a) => a.runId))];
    const runsOf = others.length ? await repo.getRuns(db, others) : [];
    const readable = await access.filter(userId, runsOf, role);
    return new Set([...rows.filter((a) => a.actingUserId === userId).map((a) => a.runId), ...readable.map((r) => r.id)]);
  };

  app.get('/approvals', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ all: z.enum(['0', '1']).optional() }).parse(req.query);
    const user = auth.user(req);
    const showAll = q.all === '1' && roleAtLeast(org.role, 'admin');
    const rows = await repo.listApprovals(db, { orgId: org.id, status: 'pending', ...(showAll ? {} : { actingUserId: user.id }) });
    // PLQ-616 (D66): admins list every pending approval (they may decide it), the tool input and the
    // detail only of runs they take part in
    const mine = await readableApprovalRuns(user.id, rows, org.role);
    return { approvals: rows.map((a) => (mine.has(a.runId) ? a : redactApproval(a))) } satisfies AgentApprovalsResponse;
  });

  /**
   * Approvals of agent turns started in a chat channel (idea F2: the card lives in the
   * conversation). Every reader of the channel sees the card and its outcome; the tool arguments
   * and the request details only the people who may read the run's content (PLQ-616, D66: its
   * participants, the members of a DM, people it is shared with), not admins. Risk chips are
   * computed here so they survive.
   */
  app.get('/approvals/channel/:channelId', member, async (req) => {
    const { channelId } = idParam('channelId').parse(req.params) as { channelId: Id };
    const org = auth.org(req);
    const user = auth.user(req);
    const chat = ctx.services.optional('chat');
    if (!chat || !(await chat.canRead(user.id, channelId))) throw notFound(sm('channelNotFound'));
    const rows = await repo.listChannelApprovals(db, { orgId: org.id, channelId });
    const readable = await readableApprovalRuns(user.id, rows, org.role);
    return {
      approvals: rows.map((a) => {
        const risk = approvalRisk(a);
        return readable.has(a.runId) ? { ...a, risk } : redactApproval({ ...a, risk });
      }),
    } satisfies AgentApprovalsResponse;
  });

  app.post('/approvals/:approvalId', signedIn, async (req) => {
    const { approvalId } = idParam('approvalId').parse(req.params) as { approvalId: Id };
    const body = decideApprovalBodySchema.parse(req.body);
    const user = auth.user(req);
    const approval = await repo.getApproval(db, approvalId);
    if (!approval) throw notFound(sm('approvalRequestNotFound'));
    const role = await auth.getOrgRole(user.id, approval.orgId);
    if (!role) throw notFound(sm('approvalRequestNotFound'));
    if (approval.actingUserId !== user.id && !roleAtLeast(role, 'admin')) throw forbidden(sm('decisionBelongsPersonAgentActsAdmin'));
    if (body.rule && body.decision !== 'approve') throw badRequest(sm('alwaysAllowRuleCreatedOnlyApproval'));
    if (body.rule && approval.status !== 'pending') throw badRequest(sm('requestAlreadyDecided'));
    // PLQ-428: the rule is checked before deciding, so a refused rule leaves the approval pending
    const ruleSpec = body.rule ? await rules.prepare(approval, { userId: user.id, isAdmin: roleAtLeast(role, 'admin') }, body.rule) : null;
    const decided = await approvals.decide(approval.id, { userId: user.id, decision: body.decision, comment: body.comment ?? null });
    if (!decided) throw badRequest(sm('requestAlreadyDecided'));
    const rule = ruleSpec ? await rules.create(ruleSpec) : null;
    // the reason of a rejection is fed back to the agent (ApprovalOutcome.comment) and, unless the
    // person opted out, kept as a lesson in memory (lessons.ts: owner → shared, anyone else → a suggestion for the owner)
    let lesson: LessonScope | null = null;
    if (decided.status === 'rejected' && decided.comment && body.lesson !== false) {
      const agent = await repo.getAgent(db, decided.agentId).catch(() => null);
      if (agent)
        lesson = await saveRejectionLesson(ctx.services.optional('knowledge'), {
          approval: decided,
          agent,
          rejecterId: user.id,
          reason: decided.comment,
          notifyOwner: lessonNotifier(ctx, agent, user.id),
        }).catch((err: unknown) => {
          ctx.log.warn({ err, approvalId: decided.id }, 'saving the rejection lesson failed');
          return null;
        });
    }
    // PLQ-616: an admin deciding a run they do not take part in gets the decision without the input
    const shown = (await readableApprovalRuns(user.id, [decided], role)).has(decided.runId) ? decided : redactApproval(decided);
    return { approval: shown, lesson, ...(rule ? { rule } : {}) };
  });

  // ---- providers (Settings → AI accounts) -----------------------------------------------------

  /** org scoped: AI accounts lists only providers installed in the org's marketplace (plus connected leftovers) */
  app.get('/providers', member, async (req) => ({ providers: await providers.infoForOrg(auth.org(req).id) }));

  app.get('/providers/:provider/status', signedIn, async (req) => {
    const { provider } = providerParam.parse(req.params);
    return { status: await providers.status(auth.user(req).id, provider) };
  });

  app.post('/providers/:provider/login', { ...signedIn, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { provider } = providerParam.parse(req.params);
    return { login: await providers.startLogin(auth.user(req).id, provider) };
  });

  app.post('/providers/:provider/login/complete', { ...signedIn, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { provider } = providerParam.parse(req.params);
    const body = loginCompleteBodySchema.parse(req.body);
    return { status: await providers.completeLogin(auth.user(req).id, provider, body) };
  });

  app.post('/providers/:provider/logout', signedIn, async (req) => {
    const { provider } = providerParam.parse(req.params);
    await providers.logout(auth.user(req).id, provider);
    return { status: await providers.status(auth.user(req).id, provider) };
  });

  // PLQ-576 (D60): server logins are deprecated: the person removes their own, an admin removes the org members'
  async function serverLoginsOfOrg(orgId: Id): Promise<{ provider: string; userIds: Id[] }[]> {
    const members = await ctx.identity.listMembers(orgId);
    return providers.serverLoginsOf(members.map((m) => m.userId));
  }

  app.delete('/providers/:provider/server-login', signedIn, async (req) => {
    const { provider } = providerParam.parse(req.params);
    const user = auth.user(req).id;
    const { removed } = await providers.removeServerLogin(user, provider);
    return { removed, status: await providers.status(user, provider) };
  });

  app.get('/providers/server-logins', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    return { serverLogins: (await serverLoginsOfOrg(auth.org(req).id)).map((e) => ({ provider: e.provider, members: e.userIds.length })) };
  });

  app.delete('/providers/server-logins', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req).id;
    const actor = auth.user(req).id;
    const before = await serverLoginsOfOrg(org);
    let removed = 0;
    for (const entry of before) {
      for (const userId of entry.userIds) {
        if ((await providers.removeServerLogin(userId, entry.provider)).removed) removed++;
      }
    }
    await ctx.audit({ orgId: org, actor: { kind: 'user', id: actor }, action: 'provider.server_logins_removed', target: org, data: { removed } });
    return { removed, serverLogins: (await serverLoginsOfOrg(org)).map((e) => ({ provider: e.provider, members: e.userIds.length })) };
  });

  app.get('/providers/:provider/limits', signedIn, async (req) => {
    const { provider } = providerParam.parse(req.params);
    const q = z.object({ force: z.enum(['0', '1']).optional() }).parse(req.query);
    return { limits: await providers.limits(auth.user(req).id, provider, { force: q.force === '1' }) };
  });

  app.post('/providers/:provider/update', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const { provider } = providerParam.parse(req.params);
    return { provider: await providers.update(provider, auth.user(req).id, auth.org(req).id) };
  });
}
