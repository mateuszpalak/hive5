import { z } from 'zod';
import {
  CHOICE_KEYS,
  longFlowSettingsSchema,
  parseCiCheckRef,
  resolveRunPayer,
  roleAtLeast,
  runWhereSchema,
  workflowDraftRequestSchema,
  workflowLongFlowBodySchema,
  type Id,
  type ProjectRepo,
  type WorkflowDraftResponse,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, HttpError, notFound, sm } from '../../sdk.ts';
import { loadWorkflowCatalog } from './catalog.ts';
import { generateDraft } from './draft.ts';
import { cleanRuleSet, gateRuleSetSchema } from './gate-rules.ts';
import { approvalChanges, normalizeGraph, validateGraph } from './graph.ts';
import { isRunParticipant, restrictRunView } from './participants.ts';
import type { WorkflowsModule } from './service.ts';
import * as store from './store.ts';
import { TEMPLATES } from './templates.ts';

const uuid = z.string().uuid();
const idParams = z.object({ id: uuid });
const runParams = z.object({ runId: uuid });
const nodeParams = z.object({ runId: uuid, nodeId: z.string().min(1).max(80) });
const contextSchema = z.record(z.string(), z.unknown()).default({});

const createBody = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000).optional(),
  projectId: uuid.nullable().optional(),
  graph: z.unknown().optional(),
  templateId: z.string().max(60).optional(),
});

const updateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(4000).optional(),
  projectId: uuid.nullable().optional(),
  graph: z.unknown().optional(),
  note: z.string().max(500).optional(),
});

const startBody = z.object({
  projectId: uuid.nullable().optional(),
  taskId: uuid.nullable().optional(),
  context: contextSchema,
  /** e.g. a client-generated id: a double click / retried request starts one run */
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  /** PLQ-561 (D57): "Decide and report" for this run (absent: the workflow's default; `{ mode: 'ask' }`: off) */
  longFlow: longFlowSettingsSchema.optional(),
});

const reviewBody = z.object({
  decision: z.enum(['accept', 'retry', 'reject']),
  comment: z.string().max(4000).optional(),
});

const FIELD_LABELS: Record<string, string> = {
  approvers: 'approvers',
  mode: 'mode',
  minApprovals: 'number of approvals',
  criteria: 'criteria',
  requiredArtifacts: 'required artifacts',
  edges: 'decision paths',
  rules: 'gate rules (roles, people, CI checks, independent review)',
};

const decisionBody = z.object({
  decision: z.enum(['approve', 'reject']),
  comment: z.string().max(4000).optional(),
  /** checklist items the approver confirms with the approval (omitted = all) */
  checkedCriteria: z.array(z.string().max(20)).max(50).optional(),
});

const criterionBody = z.object({ itemId: z.string().min(1).max(20), checked: z.boolean() });

export function registerRoutes(ctx: ModuleContext, mod: WorkflowsModule): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  async function loadDefinition(req: FastifyRequest, id: Id) {
    const org = auth.org(req);
    const def = await store.getDefinition(ctx.db, id);
    if (!def || def.orgId !== org.id) throw notFound(sm('workflowNotFound'));
    return def;
  }

  async function loadRun(req: FastifyRequest, runId: Id) {
    const user = auth.user(req);
    const run = await store.getRunRow(ctx.db, runId);
    if (!run) throw notFound(sm('runNotFound'));
    const role = await auth.getOrgRole(user.id, run.orgId);
    if (!role) throw notFound(sm('runNotFound'));
    return { run, role };
  }

  const isAdmin = (role: string) => role === 'admin' || role === 'owner';
  /** the person the run works for: whoever started it / whose account the agent steps use */
  const isRunPrincipal = (run: { startedByKind: string; startedById: Id | null; actingUserId: Id | null }, userId: Id) =>
    (run.startedByKind === 'user' && run.startedById === userId) || run.actingUserId === userId;

  /**
   * PLQ-608 (D66, PLQ-604 c1): the run page for a participant; everyone else in the org (admins
   * included) gets the run's existence and status only (`restricted`), admins also its error.
   */
  async function runDetail(req: FastifyRequest, runId: Id) {
    const viewerId = auth.user(req).id;
    const { run: row0, role } = await loadRun(req, runId);
    const view = await mod.engine.view(runId);
    if (!view) throw notFound(sm('runNotFound'));
    if (!(await isRunParticipant(ctx, row0, viewerId))) {
      const def = await store.getDefinition(ctx.db, view.workflowId);
      return {
        run: restrictRunView(view, { showError: isAdmin(role) }),
        graph: await mod.engine.graphFor(view.workflowId, view.workflowVersion),
        approvals: [],
        artifacts: [],
        gateAccess: {},
        workflow: def ? { id: def.id, name: def.name, version: def.version, slug: def.slug } : null,
        restricted: true as const,
      };
    }
    const [graph, approvals, artifacts, versions, row] = await Promise.all([
      mod.engine.graphFor(view.workflowId, view.workflowVersion),
      store.listApprovals(ctx.db, runId),
      store.listArtifacts(ctx.db, runId),
      store.getDefinition(ctx.db, view.workflowId),
      store.getRunRow(ctx.db, runId),
    ]);
    // v3: why the viewer may (not) decide on each open gate: the UI explains it
    const gateAccess: Record<Id, { canDecide: boolean; canApprove: boolean; reason: string | null }> = {};
    if (row) {
      for (const a of approvals) if (a.status === 'pending') gateAccess[a.id] = await mod.engine.gateAccess(a, row, viewerId);
    }
    return { run: view, graph, approvals, artifacts, gateAccess, workflow: versions ? { id: versions.id, name: versions.name, version: versions.version, slug: versions.slug } : null };
  }

  // ---- definitions -------------------------------------------------------------------------

  app.get('/', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ projectId: uuid.optional(), includeArchived: z.coerce.boolean().optional() }).parse(req.query);
    const workflows = await store.listDefinitions(ctx.db, org.id, { projectId: q.projectId ?? null, includeArchived: q.includeArchived ?? false });
    const stats = await ctx.db<{ workflowId: Id; total: number; active: number; lastRunAt: string | null }[]>`
      SELECT workflow_id, count(*)::int AS total,
             count(*) FILTER (WHERE status IN ('pending','running','blocked'))::int AS active,
             max(started_at) AS last_run_at
      FROM workflow_runs WHERE org_id = ${org.id} GROUP BY workflow_id`;
    const byId = new Map(stats.map((s) => [s.workflowId, s]));
    return {
      workflows: workflows.map((w) => ({
        ...w,
        stats: { total: byId.get(w.id)?.total ?? 0, active: byId.get(w.id)?.active ?? 0, lastRunAt: byId.get(w.id)?.lastRunAt ?? null },
      })),
    };
  });

  app.get('/templates', member, async () => ({ templates: TEMPLATES }));

  app.post('/validate', member, async (req) => {
    const { graph } = z.object({ graph: z.unknown() }).parse(req.body);
    return { issues: validateGraph(normalizeGraph(graph)) };
  });

  app.post('/', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = createBody.parse(req.body);
    if (body.projectId) {
      const project = await ctx.identity.getProject(body.projectId);
      if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    }
    const workflow = await mod.createDefinition({
      orgId: org.id,
      projectId: body.projectId ?? null,
      name: body.name,
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.graph !== undefined ? { graph: body.graph } : {}),
      ...(body.templateId ? { templateId: body.templateId } : {}),
      createdBy: user.id,
    });
    reply.code(201);
    return { workflow };
  });

  /**
   * PLQ-528: a workflow draft from a plain-language description. Answers a draft only: nothing is
   * saved or started (the editor saves it with `POST /`). Paid by the person asking (D9), never
   * another account; the description is data (see `draft.ts` for what is enforced in code).
   */
  app.post('/draft', { preHandler: member.preHandler, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req): Promise<WorkflowDraftResponse> => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = workflowDraftRequestSchema.parse(req.body);
    let project: { id: Id; name: string } | null = null;
    if (body.projectId) {
      const p = await ctx.identity.getProject(body.projectId);
      if (!p || p.orgId !== org.id) throw notFound(sm('projectNotFound'));
      project = { id: p.id, name: p.name };
    }
    const previous = body.previous ? normalizeGraph(body.previous.graph) : null;
    const judge = ctx.services.optional('agents')?.quickJudge;
    if (!judge) throw new HttpError(503, 'service_unavailable', sm('workflowDraftUnavailable'));
    // D9: the caller pays; a blocked payer gets an error, never another account
    const payer = resolveRunPayer({ actingUserId: user.id });
    const outcome = await generateDraft(judge, {
      orgId: org.id,
      requester: { id: user.id, name: user.name },
      payerUserId: payer.userId,
      description: body.description,
      project,
      previous,
      instruction: body.instruction ?? null,
      catalog: await loadWorkflowCatalog(ctx, org.id),
    });
    if (outcome.ok) return outcome.draft;
    const f = outcome.failure;
    if (f.kind === 'payer') {
      throw f.reason === 'limit' ? new HttpError(409, 'limit_exhausted', sm('workflowDraftLimit')) : new HttpError(409, 'payer_no_account', sm('workflowDraftNoAccount'));
    }
    // PLQ-571 (D60 f2): the model call runs on the person's own device
    if (f.kind === 'device') throw new HttpError(409, 'payer_no_device', sm(f.reason === 'device_outdated' ? 'workflowDraftDeviceOutdated' : 'workflowDraftNoDevice'), { reason: f.reason });
    if (f.kind === 'provider') {
      ctx.log.warn({ reason: f.reason, error: f.error }, 'workflow draft: provider call failed');
      throw new HttpError(f.reason === 'unavailable' ? 503 : 502, f.reason === 'unavailable' ? 'provider_unavailable' : 'provider_error', sm('workflowDraftProviderFailed'));
    }
    throw new HttpError(422, 'workflow_draft_failed', sm('workflowDraftFailed'), { attempts: f.attempts, errors: f.errors.slice(0, 20) });
  });

  app.get('/catalog', member, async (req) => {
    const org = auth.org(req);
    const { agents, members, actions, remoteAgents } = await loadWorkflowCatalog(ctx, org.id);
    return {
      agents: agents.map((a) => ({ id: a.id, slug: a.slug, name: a.name, avatar: a.avatar, role: a.role, status: a.status, provider: a.provider, model: a.model })),
      members,
      actions,
      remoteAgents,
    };
  });

  app.get('/approvals/pending', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const q = z.object({ all: z.coerce.boolean().optional() }).parse(req.query);
    const all = q.all === true && (org.role === 'admin' || org.role === 'owner');
    return { approvals: await store.listPendingApprovals(ctx.db, org.id, { userId: user.id, all }) };
  });

  // ---- gate rules (v3, PLAN §15.1 p.12) -----------------------------------------------------

  /** Org and project defaults of gate rules (everyone sees them; admins change them). */
  app.get('/gate-rules', member, async (req) => {
    const org = auth.org(req);
    const rows = await store.listGateRules(ctx.db, org.id);
    return {
      org: rows.find((r) => r.projectId === null) ?? null,
      projects: rows.filter((r) => r.projectId !== null),
      canEdit: isAdmin(org.role),
    };
  });

  const rulesBody = z.object({ rules: gateRuleSetSchema });

  app.put('/gate-rules/org', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    if (!isAdmin(org.role)) throw forbidden(sm('onlyAdminChangeGateRulesOrganization'));
    const { rules } = rulesBody.parse(req.body);
    const clean = cleanRuleSet(rules);
    await assertMembers(org.id, clean.requiredUserIds ?? []);
    await assertCheckRepos(clean.requiredChecks ?? [], await ctx.identity.listOrgRepos(org.id));
    const row = await store.putGateRules(ctx.db, { orgId: org.id, projectId: null, rules: clean, userId: user.id });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'workflow.gate_rules.updated', target: org.id, data: { level: 'org', rules: clean as never } });
    return { rules: row };
  });

  app.put('/gate-rules/projects/:projectId', member, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    if (!isAdmin(org.role)) throw forbidden(sm('onlyAdminChangeGateRulesProject'));
    const { projectId } = z.object({ projectId: uuid }).parse(req.params);
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    const { rules } = rulesBody.parse(req.body);
    const clean = cleanRuleSet(rules);
    await assertMembers(org.id, clean.requiredUserIds ?? []);
    await assertCheckRepos(clean.requiredChecks ?? [], await ctx.identity.listProjectRepos(projectId));
    const row = await store.putGateRules(ctx.db, { orgId: org.id, projectId, rules: clean, userId: user.id });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'workflow.gate_rules.updated', target: projectId, data: { level: 'project', rules: clean as never } });
    return { rules: row };
  });

  app.delete('/gate-rules/projects/:projectId', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    if (!isAdmin(org.role)) throw forbidden(sm('onlyAdminChangeGateRulesProject'));
    const { projectId } = z.object({ projectId: uuid }).parse(req.params);
    await store.deleteGateRules(ctx.db, org.id, projectId);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'workflow.gate_rules.deleted', target: projectId });
    reply.code(204);
  });

  /**
   * PLQ-457: `check@repo` must name a known repository (a slug or GitHub owner/name of the
   * project's repositories; for org rules, of any repository in the org).
   */
  async function assertCheckRepos(checks: string[], repos: ProjectRepo[]) {
    const known = new Set(repos.flatMap((r) => [r.slug.toLowerCase(), ...(r.githubRepo ? [r.githubRepo.toLowerCase()] : [])]));
    const unknown = checks.map(parseCiCheckRef).filter((c) => c.repo && !known.has(c.repo.toLowerCase()));
    if (unknown.length) throw badRequest(sm('unknownCiRepository', { checks: unknown.map((c) => `${c.name}@${c.repo}`).join(', ') }));
  }

  async function assertMembers(orgId: Id, ids: Id[]) {
    if (!ids.length) return;
    const members = new Set((await ctx.identity.listMembers(orgId)).map((m) => m.userId));
    if (ids.some((id) => !members.has(id))) throw badRequest(sm('requiredPeopleMustMembersOrganization'));
  }

  /** v3: rules cards of open gates: of runs linked to a task (task context) or to a pull request. */
  app.get('/gates', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ taskId: uuid.optional(), repo: z.string().max(200).optional(), number: z.coerce.number().int().min(1).optional() }).parse(req.query);
    if (q.taskId) return { gates: await mod.engine.gateCardsForTask(org.id, q.taskId) };
    if (q.repo && q.number) return { gates: await mod.engine.gateCardsForPullRequest(org.id, q.repo, q.number) };
    throw badRequest(sm('giveTaskidRepoNumber'));
  });

  // ---- runs --------------------------------------------------------------------------------

  app.get('/runs', member, async (req) => {
    const org = auth.org(req);
    const viewerId = auth.user(req).id;
    const q = z
      .object({
        workflowId: uuid.optional(),
        taskId: uuid.optional(),
        /** PLQ-608 (D66 e2): a project, or `none` = runs without a project */
        projectId: z.union([uuid, z.literal('none')]).optional(),
        status: z.enum(['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled', 'active']).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        before: z.string().datetime({ offset: true }).optional(),
      })
      .parse(req.query);
    const rows = await store.listRunRows(ctx.db, {
      orgId: org.id,
      ...(q.workflowId ? { workflowId: q.workflowId } : {}),
      ...(q.taskId ? { taskId: q.taskId } : {}),
      ...(q.projectId ? { projectId: q.projectId === 'none' ? null : q.projectId } : {}),
      ...(q.status === 'active' ? { statuses: ['pending', 'running', 'blocked'] } : q.status ? { status: q.status } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.before ? { before: q.before } : {}),
      viewerId,
    });
    const open = await store.openStepsOfRuns(
      ctx.db,
      rows.filter((r) => r.status === 'blocked').map((r) => r.id),
    );
    // PLQ-608 (D66, c1): every member sees that a run exists and its status; the rest only participants
    return {
      runs: rows.map((r) => {
        const view = store.toRunView(r, [], r.workflowName, [], open.get(r.id) ?? []);
        return r.participant ? view : restrictRunView(view, { showError: isAdmin(org.role) });
      }),
    };
  });

  app.get('/runs/:runId', member, async (req) => {
    const { runId } = runParams.parse(req.params);
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/approvals/:nodeId', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    await loadRun(req, runId);
    const body = decisionBody.parse(req.body);
    await mod.engine.approveGate({
      runId,
      nodeId,
      decision: body.decision,
      ...(body.comment ? { comment: body.comment } : {}),
      ...(body.checkedCriteria ? { checkedCriteria: body.checkedCriteria } : {}),
      actingUserId: user.id,
    });
    return runDetail(req, runId);
  });

  /** v3: tick / untick an acceptance criterion of the gate's checklist. */
  app.post('/runs/:runId/approvals/:nodeId/criteria', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    await loadRun(req, runId);
    const body = criterionBody.parse(req.body);
    await mod.engine.setGateCriterion({ runId, nodeId, itemId: body.itemId, checked: body.checked, actingUserId: user.id });
    return runDetail(req, runId);
  });

  /**
   * v3 (PLAN §15.1 p.3a): record an agent's opinion on a gate: e.g. the owner relays the review
   * an agent wrote elsewhere. Only the agent's owner or an admin; the opinion never counts toward
   * a human approval (same path as the agents' `workflow_gate_decide` tool).
   */
  app.post('/runs/:runId/approvals/:nodeId/agent', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const org = auth.org(req);
    await loadRun(req, runId);
    const body = z.object({ agentId: z.string().uuid(), decision: z.enum(['approve', 'reject']), comment: z.string().max(4000).optional() }).parse(req.body);
    const agent = await ctx.services
      .optional('agents')
      ?.getAgent(body.agentId)
      .catch(() => null);
    if (!agent || agent.orgId !== org.id) throw notFound(sm('agentNotFound'));
    const ownerId = agent.ownerId ?? agent.authorId ?? null;
    if (ownerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden(sm('onlyAgentOwnerAdminRecordAgent'));
    await mod.engine.decideGateAsAgent({ runId, nodeId, agentId: agent.id, decision: body.decision, ...(body.comment ? { comment: body.comment } : {}) });
    return runDetail(req, runId);
  });

  /** v3: re-evaluate the gate's rules card now (fresh CI status). */
  app.post('/runs/:runId/approvals/:nodeId/rules/refresh', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    await loadRun(req, runId);
    await mod.engine.refreshGate({ runId, nodeId, freshCi: true });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/steps/:nodeId/complete', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    const body = z.object({ comment: z.string().max(4000).optional(), failed: z.boolean().optional(), output: z.string().max(200_000).optional() }).parse(req.body ?? {});
    if (body.output !== undefined) {
      // a hand-written agent/action result feeds conditions and artifacts → run principal or admin only
      if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('stepResultFilledPersonWhoStarted'));
    } else if (!isRunPrincipal(run, user.id) && !isAdmin(role)) {
      const step = (await store.latestSteps(ctx.db, runId)).find((st) => st.nodeId === nodeId);
      const taskId = typeof step?.meta['taskId'] === 'string' ? step.meta['taskId'] : null;
      const task = taskId
        ? await ctx.services
            .optional('tasks')
            ?.getTask(taskId)
            .catch(() => null)
        : null;
      const assignee = task?.assignee;
      if (!(assignee?.kind === 'user' && assignee.id === user.id)) throw forbidden(sm('taskMarkedAssigneePersonWhoStarted'));
    }
    if (body.output !== undefined) {
      // agent / action step completed by hand (e.g. no Claude account connected)
      await mod.engine.completeStepManually({ runId, nodeId, actingUserId: user.id, output: body.output, ...(body.comment ? { comment: body.comment } : {}) });
    } else {
      await mod.engine.completeHumanTask({ runId, nodeId, actingUserId: user.id, ...(body.comment ? { comment: body.comment } : {}), ...(body.failed ? { failed: true } : {}) });
    }
    return runDetail(req, runId);
  });

  /** "Review manually": decide a needs_review step (Retry / Mark as done / Reject). */
  app.post('/runs/:runId/steps/:nodeId/review', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    // the decision says whether an external effect happened → run principal or admin
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('stepReviewedPersonWhoStartedRun'));
    const body = reviewBody.parse(req.body ?? {});
    await mod.engine.reviewStep({ runId, nodeId, decision: body.decision, ...(body.comment ? { comment: body.comment } : {}), actingUserId: user.id });
    return runDetail(req, runId);
  });

  /**
   * PLQ-561 (D57): choose an option of a decision point that waits for a person. Not a gate (D7):
   * the run principal or an admin chooses, in an app session (an API token could let an agent
   * answer its own question while the run asks).
   */
  app.post('/runs/:runId/steps/:nodeId/choose', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    if (user.client === 'api') throw forbidden(sm('decisionChosenInApp'));
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('decisionChosenByStarterOrAdmin'));
    const body = z.object({ key: z.enum(CHOICE_KEYS), comment: z.string().max(2000).optional() }).parse(req.body ?? {});
    await mod.engine.chooseOption({ runId, nodeId, key: body.key, actingUserId: user.id, ...(body.comment ? { comment: body.comment } : {}) });
    return runDetail(req, runId);
  });

  /** PLQ-541 (D52): "Skip this reviewer" on a multi-model review step that waits for a blocked reviewer. */
  app.post('/runs/:runId/steps/:nodeId/skip-reviewer', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    // a human decision (D5): never through a personal API token (scripts, MCP, agents)
    if (user.client === 'api') throw forbidden(sm('reviewerSkippedInApp'));
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('onlyStarterOrAdminSkipsReviewer'));
    const body = z.object({ index: z.number().int().min(0).max(2) }).parse(req.body ?? {});
    await mod.engine.skipReviewer({ runId, nodeId, index: body.index, actingUserId: user.id });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/cancel', member, async (req) => {
    const { runId } = runParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    const isStarter = run.startedByKind === 'user' && run.startedById === user.id;
    if (!isStarter && role === 'member') throw forbidden(sm('onlyStarterOrAdminCancels'));
    const body = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
    await mod.engine.cancelRun({ runId, actingUserId: user.id, ...(body.reason ? { reason: body.reason } : {}) });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/retry', member, async (req) => {
    const { runId } = runParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('onlyStarterOrAdminRetries'));
    await mod.engine.retryRun({ runId, actingUserId: user.id });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/artifacts', member, async (req, reply) => {
    const { runId } = runParams.parse(req.params);
    const user = auth.user(req);
    const { run } = await loadRun(req, runId);
    // PLQ-608 (D66): only a participant adds to what the run produced
    if (!(await isRunParticipant(ctx, run, user.id))) throw forbidden(sm('runPrivateParticipantsOnly'));
    const body = z.object({ name: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(200).optional(), body: z.string().min(1).max(200_000) }).parse(req.body);
    const artifact = await mod.engine.saveArtifact({
      runId,
      stepId: null,
      nodeId: null,
      name: body.name,
      title: body.title ?? body.name,
      body: body.body,
      author: { kind: 'user', id: user.id },
    });
    reply.code(201);
    return { artifact };
  });

  // ---- helpers for the run launcher ---------------------------------------------------------

  app.get('/tasks', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ projectId: uuid }).parse(req.query);
    const project = await ctx.identity.getProject(q.projectId);
    if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    const tasks = ctx.services.optional('tasks');
    if (!tasks) return { tasks: [], available: false };
    const list = await tasks.listTasks({ projectId: q.projectId, limit: 300 }).catch(() => []);
    return {
      tasks: list.slice(0, 300).map((t) => ({ id: t.id, number: t.number, title: t.title, status: t.status, priority: t.priority })),
      available: true,
    };
  });

  app.get('/tasks/:taskId', member, async (req) => {
    const org = auth.org(req);
    const { taskId } = z.object({ taskId: uuid }).parse(req.params);
    const task = await ctx.services
      .optional('tasks')
      ?.getTask(taskId)
      .catch(() => null);
    if (!task || task.orgId !== org.id) throw notFound(sm('taskNotFound'));
    return { task: { id: task.id, number: task.number, title: task.title, status: task.status, priority: task.priority, projectId: task.projectId, description: task.description } };
  });

  // ---- single definition -------------------------------------------------------------------

  app.get('/:id', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const workflow = await loadDefinition(req, id);
    const versions = await store.listVersions(ctx.db, id);
    return { workflow, versions, issues: validateGraph(workflow.graph) };
  });

  app.get('/:id/versions/:version', member, async (req) => {
    const { id, version } = z.object({ id: uuid, version: z.coerce.number().int().min(1) }).parse(req.params);
    await loadDefinition(req, id);
    const snap = await store.getVersion(ctx.db, id, version);
    if (!snap) throw notFound(sm('versionNotFound'));
    return { version: snap };
  });

  app.put('/:id', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    // agent nodes run on other people's accounts and action nodes use the org's tokens:
    // only the author or an admin may change a definition; marketplace ones are read-only
    if (def.source === 'marketplace') throw forbidden(sm('marketplaceWorkflowReadOnlyDuplicateMake'));
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('workflowEditedAuthorAdmin'));
    const body = updateBody.parse(req.body);
    if (body.projectId) {
      const project = await ctx.identity.getProject(body.projectId);
      if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
    }
    if (body.graph !== undefined && !isAdmin(org.role)) {
      // gates are the team's control points: weakening them (other approvers, criteria, removing
      // the gate …) is an admin decision even for the workflow's author
      const changes = approvalChanges(def.graph, normalizeGraph(body.graph));
      if (changes.length) {
        const what = changes.map((c) => (c.change === 'removed' ? `"${c.label}" (removed)` : `"${c.label}" (${c.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')})`)).join('; ');
        throw forbidden(sm('changingApproversCriteriaApprovalGateNeeds', { what }));
      }
    }
    const workflow = await mod.updateDefinition(
      id,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
        ...(body.graph !== undefined ? { graph: body.graph } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      },
      user.id,
    );
    return { workflow, issues: validateGraph(workflow.graph) };
  });

  /**
   * PLQ-561 (D57): the workflow's "Decide and report" default. Only the author or an admin, and
   * switching it on only in an app session (a personal API token never can); `{ mode: 'ask' }`
   * clears it. Event / schedule / webhook starts use it only when the author set it (D9).
   */
  app.put('/:id/long-flow', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('workflowLongFlowAuthorOrAdmin'));
    const { longFlow } = workflowLongFlowBodySchema.parse(req.body);
    if (longFlow.mode === 'decide_and_report' && user.client === 'api') throw forbidden(sm('decideAndReportApiToken'));
    const settings = longFlow.mode === 'decide_and_report' ? longFlow : null;
    const workflow = await mod.setLongFlow(id, settings, user.id);
    return { workflow };
  });

  /**
   * PLQ-574 (D60, b2): "Where to run" for event / schedule / webhook starts: one device of the
   * author, or null = any online device of the author. Only the author or an admin; a device must
   * be the author's own (c1), even when an admin sets it.
   */
  app.put('/:id/run-where', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('workflowRunWhereAuthorOrAdmin'));
    const { runWhere } = z.object({ runWhere: runWhereSchema }).parse(req.body ?? {});
    const deviceId = runWhere?.startsWith('device:') ? runWhere.slice('device:'.length) : null;
    if (deviceId) {
      const runners = ctx.services.optional('runners');
      const own = def.createdBy && runners?.runRunnerDevices ? await runners.runRunnerDevices(def.createdBy, def.orgId) : [];
      if (!own.some((d) => d.id === deviceId)) throw badRequest(sm('runWhereDeviceNotAuthor'));
    }
    const workflow = await mod.setRunWhere(id, runWhere === 'my-device' ? null : runWhere, user.id);
    return { workflow };
  });

  /** PLQ-574 (D60, a1): "Try again" on an agent step blocked without the author's device. */
  app.post('/runs/:runId/steps/:nodeId/retry-runner', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('onlyStarterOrAdminRetries'));
    if (!(await mod.engine.retryRunnerHold({ runId, nodeId, actingUserId: user.id }))) throw new HttpError(409, 'not_waiting', sm('stepNotWaitingRunner'));
    return runDetail(req, runId);
  });

  app.post('/:id/duplicate', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const def = await loadDefinition(req, id);
    const workflow = await mod.createDefinition({
      orgId: def.orgId,
      projectId: def.projectId,
      name: `${def.name} (copy)`,
      description: def.description,
      graph: def.graph,
      createdBy: user.id,
    });
    reply.code(201);
    return { workflow };
  });

  app.delete('/:id', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('onlyAuthorAdminDeleteWorkflow'));
    await mod.archiveDefinition(id, user.id);
    reply.code(204);
  });

  app.post('/:id/runs', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const def = await loadDefinition(req, id);
    const body = startBody.parse(req.body ?? {});
    const run = await mod.engine.startRun({
      workflowId: def.id,
      orgId: def.orgId,
      projectId: body.projectId ?? null,
      taskId: body.taskId ?? null,
      context: body.context as never,
      startedBy: { kind: 'user', id: user.id },
      ...(body.idempotencyKey ? { idempotencyKey: `user:${user.id}:${body.idempotencyKey}` } : {}),
      // PLQ-561 (D57): the client decides whether the workflow's default may apply (only the app)
      longFlow: { via: user.client === 'api' ? 'api' : 'app', ...(body.longFlow ? { settings: body.longFlow } : {}) },
    });
    reply.code(201);
    return { run };
  });
}
