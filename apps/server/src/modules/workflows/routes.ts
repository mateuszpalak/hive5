import { z } from 'zod';
import { parseCiCheckRef, roleAtLeast, type Id, type ProjectRepo, type Task, type TasksService } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound } from '../../sdk.ts';
import { BUILTIN_ACTIONS } from './executors.ts';
import { cleanRuleSet, gateRuleSetSchema } from './gate-rules.ts';
import { approvalChanges, normalizeGraph, validateGraph } from './graph.ts';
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
});

const reviewBody = z.object({
  decision: z.enum(['accept', 'retry', 'reject']),
  comment: z.string().max(4000).optional(),
});

const FIELD_LABELS: Record<string, string> = {
  approvers: 'zatwierdzający',
  mode: 'tryb',
  minApprovals: 'liczba zatwierdzeń',
  criteria: 'kryteria',
  requiredArtifacts: 'wymagane artefakty',
  edges: 'ścieżki decyzji',
  rules: 'reguły bramki (role, osoby, checki CI, niezależne review)',
};

const decisionBody = z.object({
  decision: z.enum(['approve', 'reject']),
  comment: z.string().max(4000).optional(),
  /** checklist items the approver confirms with the approval (omitted = all) */
  checkedCriteria: z.array(z.string().max(20)).max(50).optional(),
});

const criterionBody = z.object({ itemId: z.string().min(1).max(20), checked: z.boolean() });

export interface ActionInfo {
  name: string;
  app: string;
  description: string;
  installed: boolean;
  /** JSON schema of the input (when the plugin could be loaded) */
  params: unknown;
}

type TasksWithList = TasksService & { listTasks?: (filter: { projectId: Id; limit?: number }) => Promise<Task[]> };

export function registerRoutes(ctx: ModuleContext, mod: WorkflowsModule): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  async function loadDefinition(req: FastifyRequest, id: Id) {
    const org = auth.org(req);
    const def = await store.getDefinition(ctx.db, id);
    if (!def || def.orgId !== org.id) throw notFound('Nie znaleziono workflow');
    return def;
  }

  async function loadRun(req: FastifyRequest, runId: Id) {
    const user = auth.user(req);
    const run = await store.getRunRow(ctx.db, runId);
    if (!run) throw notFound('Nie znaleziono przebiegu');
    const role = await auth.getOrgRole(user.id, run.orgId);
    if (!role) throw notFound('Nie znaleziono przebiegu');
    return { run, role };
  }

  const isAdmin = (role: string) => role === 'admin' || role === 'owner';
  /** the person the run works for: whoever started it / whose account the agent steps use */
  const isRunPrincipal = (run: { startedByKind: string; startedById: Id | null; actingUserId: Id | null }, userId: Id) =>
    (run.startedByKind === 'user' && run.startedById === userId) || run.actingUserId === userId;

  async function runDetail(runId: Id, viewerId?: Id) {
    const view = await mod.engine.view(runId);
    if (!view) throw notFound('Nie znaleziono przebiegu');
    const [graph, approvals, artifacts, versions, row] = await Promise.all([
      mod.engine.graphFor(view.workflowId, view.workflowVersion),
      store.listApprovals(ctx.db, runId),
      store.listArtifacts(ctx.db, runId),
      store.getDefinition(ctx.db, view.workflowId),
      store.getRunRow(ctx.db, runId),
    ]);
    // v3: why the viewer may (not) decide on each open gate — the UI explains it
    const gateAccess: Record<Id, { canDecide: boolean; canApprove: boolean; reason: string | null }> = {};
    if (viewerId && row) {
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
      if (!project || project.orgId !== org.id) throw notFound('Nie znaleziono projektu');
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

  app.get('/catalog', member, async (req) => {
    const org = auth.org(req);
    const agentsSvc = ctx.services.optional('agents');
    const agents = agentsSvc ? (await agentsSvc.listAgents(org.id).catch(() => [])).map((a) => ({ id: a.id, slug: a.slug, name: a.name, avatar: a.avatar, role: a.role, status: a.status })) : [];
    const members = (await ctx.identity.listMembers(org.id)).map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, avatarUrl: m.user.avatarUrl, role: m.role }));
    const installedApps = new Set(
      (
        (await ctx.services
          .optional('marketplace')
          ?.getInstalled({ orgId: org.id, kind: 'app' })
          .catch(() => [])) ?? []
      )
        .filter((i) => i.enabled)
        .map((i) => i.slug),
    );
    const actions: ActionInfo[] = Object.entries(BUILTIN_ACTIONS).map(([name, a]) => ({
      name,
      app: 'hive',
      description: a.description,
      installed: true,
      params: { type: 'object', properties: Object.fromEntries(a.params.map((p) => [p, {}])) },
    }));
    if (ctx.plugins.available().length === 0) await ctx.plugins.scan().catch(() => []);
    const seen = new Set<string>();
    for (const info of ctx.plugins.available()) {
      if (info.manifest.kind !== 'app' || seen.has(info.slug)) continue;
      seen.add(info.slug);
      const names = info.manifest.app.actions;
      let defs: Record<string, { description: string; inputSchema: z.ZodType }> = {};
      try {
        defs = ((await ctx.plugins.getApp(info.slug)).actions ?? {}) as typeof defs;
      } catch (err) {
        ctx.log.debug({ err, plugin: info.slug }, 'cannot load app plugin for action catalog');
      }
      for (const name of new Set([...names, ...Object.keys(defs)])) {
        const def = defs[name];
        let params: unknown = null;
        if (def) {
          try {
            params = z.toJSONSchema(def.inputSchema, { unrepresentable: 'any', io: 'input' });
          } catch {
            params = null;
          }
        }
        actions.push({ name, app: info.slug, description: def?.description ?? name, installed: installedApps.has(info.slug), params });
      }
    }
    // remote A2A agents can do agent steps too (config.remoteAgent = slug)
    const remoteAgents = (
      (await ctx.services
        .optional('a2a')
        ?.mentionables(org.id)
        .catch(() => [])) ?? []
    ).map((r) => ({ id: r.id, slug: r.slug, name: r.name, description: r.description }));
    return { agents, members, actions, remoteAgents };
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
    if (!isAdmin(org.role)) throw forbidden('Reguły bramek organizacji może zmieniać administrator');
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
    if (!isAdmin(org.role)) throw forbidden('Reguły bramek projektu może zmieniać administrator');
    const { projectId } = z.object({ projectId: uuid }).parse(req.params);
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== org.id) throw notFound('Nie znaleziono projektu');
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
    if (!isAdmin(org.role)) throw forbidden('Reguły bramek projektu może zmieniać administrator');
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
    if (unknown.length) throw badRequest(`Nieznane repozytorium w checku CI: ${unknown.map((c) => `${c.name}@${c.repo}`).join(', ')}`);
  }

  async function assertMembers(orgId: Id, ids: Id[]) {
    if (!ids.length) return;
    const members = new Set((await ctx.identity.listMembers(orgId)).map((m) => m.userId));
    if (ids.some((id) => !members.has(id))) throw badRequest('Wymagane osoby muszą należeć do organizacji');
  }

  /** v3: rules cards of open gates — of runs linked to a task (task context) or to a pull request. */
  app.get('/gates', member, async (req) => {
    const org = auth.org(req);
    const q = z.object({ taskId: uuid.optional(), repo: z.string().max(200).optional(), number: z.coerce.number().int().min(1).optional() }).parse(req.query);
    if (q.taskId) return { gates: await mod.engine.gateCardsForTask(org.id, q.taskId) };
    if (q.repo && q.number) return { gates: await mod.engine.gateCardsForPullRequest(org.id, q.repo, q.number) };
    throw badRequest('Podaj taskId albo repo i number');
  });

  // ---- runs --------------------------------------------------------------------------------

  app.get('/runs', member, async (req) => {
    const org = auth.org(req);
    const q = z
      .object({
        workflowId: uuid.optional(),
        taskId: uuid.optional(),
        projectId: uuid.optional(),
        status: z.enum(['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled', 'active']).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
        before: z.string().datetime({ offset: true }).optional(),
      })
      .parse(req.query);
    const rows = await store.listRunRows(ctx.db, {
      orgId: org.id,
      ...(q.workflowId ? { workflowId: q.workflowId } : {}),
      ...(q.taskId ? { taskId: q.taskId } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.status === 'active' ? { statuses: ['pending', 'running', 'blocked'] } : q.status ? { status: q.status } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.before ? { before: q.before } : {}),
    });
    return { runs: rows.map((r) => store.toRunView(r, [], r.workflowName)) };
  });

  app.get('/runs/:runId', member, async (req) => {
    const { runId } = runParams.parse(req.params);
    await loadRun(req, runId);
    return runDetail(runId, auth.user(req).id);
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
    return runDetail(runId, user.id);
  });

  /** v3: tick / untick an acceptance criterion of the gate's checklist. */
  app.post('/runs/:runId/approvals/:nodeId/criteria', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    await loadRun(req, runId);
    const body = criterionBody.parse(req.body);
    await mod.engine.setGateCriterion({ runId, nodeId, itemId: body.itemId, checked: body.checked, actingUserId: user.id });
    return runDetail(runId, user.id);
  });

  /**
   * v3 (PLAN §15.1 p.3a): record an agent's opinion on a gate — e.g. the owner relays the review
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
    if (!agent || agent.orgId !== org.id) throw notFound('Nie znaleziono agenta');
    const ownerId = agent.ownerId ?? agent.authorId ?? null;
    if (ownerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden('Opinię agenta może zapisać tylko jego właściciel albo administrator');
    await mod.engine.decideGateAsAgent({ runId, nodeId, agentId: agent.id, decision: body.decision, ...(body.comment ? { comment: body.comment } : {}) });
    return runDetail(runId, user.id);
  });

  /** v3: re-evaluate the gate's rules card now (fresh CI status). */
  app.post('/runs/:runId/approvals/:nodeId/rules/refresh', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    await loadRun(req, runId);
    await mod.engine.refreshGate({ runId, nodeId, freshCi: true });
    return runDetail(runId, user.id);
  });

  app.post('/runs/:runId/steps/:nodeId/complete', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    const body = z.object({ comment: z.string().max(4000).optional(), failed: z.boolean().optional(), output: z.string().max(200_000).optional() }).parse(req.body ?? {});
    if (body.output !== undefined) {
      // a hand-written agent/action result feeds conditions and artifacts → run principal or admin only
      if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden('Wynik kroku może uzupełnić osoba uruchamiająca przebieg albo administrator');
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
      if (!(assignee?.kind === 'user' && assignee.id === user.id)) throw forbidden('Zadanie może oznaczyć osoba przypisana, uruchamiająca przebieg albo administrator');
    }
    if (body.output !== undefined) {
      // agent / action step completed by hand (e.g. no Claude account connected)
      await mod.engine.completeStepManually({ runId, nodeId, actingUserId: user.id, output: body.output, ...(body.comment ? { comment: body.comment } : {}) });
    } else {
      await mod.engine.completeHumanTask({ runId, nodeId, actingUserId: user.id, ...(body.comment ? { comment: body.comment } : {}), ...(body.failed ? { failed: true } : {}) });
    }
    return runDetail(runId, auth.user(req).id);
  });

  /** „Sprawdź ręcznie”: decide a needs_review step (Ponów / Oznacz jako wykonane / Odrzuć). */
  app.post('/runs/:runId/steps/:nodeId/review', member, async (req) => {
    const { runId, nodeId } = nodeParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    // the decision says whether an external effect happened → run principal or admin
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden('Krok może sprawdzić osoba uruchamiająca przebieg albo administrator');
    const body = reviewBody.parse(req.body ?? {});
    await mod.engine.reviewStep({ runId, nodeId, decision: body.decision, ...(body.comment ? { comment: body.comment } : {}), actingUserId: user.id });
    return runDetail(runId, auth.user(req).id);
  });

  app.post('/runs/:runId/cancel', member, async (req) => {
    const { runId } = runParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    const isStarter = run.startedByKind === 'user' && run.startedById === user.id;
    if (!isStarter && role === 'member') throw forbidden('Anulować może osoba uruchamiająca lub administrator');
    const body = z.object({ reason: z.string().max(500).optional() }).parse(req.body ?? {});
    await mod.engine.cancelRun({ runId, actingUserId: user.id, ...(body.reason ? { reason: body.reason } : {}) });
    return runDetail(runId, auth.user(req).id);
  });

  app.post('/runs/:runId/retry', member, async (req) => {
    const { runId } = runParams.parse(req.params);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden('Ponowić może osoba uruchamiająca przebieg albo administrator');
    await mod.engine.retryRun({ runId, actingUserId: user.id });
    return runDetail(runId, auth.user(req).id);
  });

  app.post('/runs/:runId/artifacts', member, async (req, reply) => {
    const { runId } = runParams.parse(req.params);
    const user = auth.user(req);
    await loadRun(req, runId);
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
    if (!project || project.orgId !== org.id) throw notFound('Nie znaleziono projektu');
    const tasks = ctx.services.optional('tasks') as TasksWithList | undefined;
    if (!tasks || typeof tasks.listTasks !== 'function') return { tasks: [], available: false };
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
    if (!task || task.orgId !== org.id) throw notFound('Nie znaleziono zadania');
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
    if (!snap) throw notFound('Nie znaleziono wersji');
    return { version: snap };
  });

  app.put('/:id', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    // agent nodes run on other people's accounts and action nodes use the org's tokens:
    // only the author or an admin may change a definition; marketplace ones are read-only
    if (def.source === 'marketplace') throw forbidden('Workflow z Marketplace jest tylko do odczytu — zduplikuj go, aby wprowadzić zmiany');
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden('Workflow może edytować jego autor albo administrator');
    const body = updateBody.parse(req.body);
    if (body.projectId) {
      const project = await ctx.identity.getProject(body.projectId);
      if (!project || project.orgId !== org.id) throw notFound('Nie znaleziono projektu');
    }
    if (body.graph !== undefined && !isAdmin(org.role)) {
      // gates are the team's control points: weakening them (other approvers, criteria, removing
      // the gate …) is an admin decision even for the workflow's author
      const changes = approvalChanges(def.graph, normalizeGraph(body.graph));
      if (changes.length) {
        const what = changes.map((c) => (c.change === 'removed' ? `„${c.label}” (usunięcie)` : `„${c.label}” (${c.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')})`)).join('; ');
        throw forbidden(`Zmiana zatwierdzających lub kryteriów bramki akceptacji wymaga uprawnień administratora: ${what}`);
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

  app.post('/:id/duplicate', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const user = auth.user(req);
    const def = await loadDefinition(req, id);
    const workflow = await mod.createDefinition({
      orgId: def.orgId,
      projectId: def.projectId,
      name: `${def.name} (kopia)`,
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
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden('Usunąć workflow może autor lub administrator');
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
    });
    reply.code(201);
    return { run };
  });
}
