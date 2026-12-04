import { z } from 'zod';
import { PENDING_MEMORY_CHOICES, searchOptionsSchema, type Actor, type KnowledgeScope } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../sdk.ts';
import { MCP_TOOLS } from './mcp.ts';
import { MAX_BODY, MAX_MEMORY, MAX_TITLE, type Knowledge } from './service.ts';
import type { SemanticIndex } from './semantic/index.ts';
import { ALL_DOC_TYPES, SCOPE_KINDS } from './types.ts';

const uuid = z.string().uuid();
const docType = z.enum(ALL_DOC_TYPES);
const scopeKind = z.enum(SCOPE_KINDS);
const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (v) =>
      typeof v === 'string' && v
        ? v
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    z.array(item).optional(),
  );

/** Scope as sent by the UI; org id comes from the request, the user scope is always "me". */
export const scopeInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('org') }),
  z.object({ kind: z.literal('project'), projectId: uuid }),
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('agent'), agentId: uuid }),
]);
export type ScopeInput = z.infer<typeof scopeInputSchema>;

export function toKnowledgeScope(input: ScopeInput, orgId: string, userId: string): KnowledgeScope {
  switch (input.kind) {
    case 'org':
      return { kind: 'org', orgId };
    case 'project':
      return { kind: 'project', orgId, projectId: input.projectId };
    case 'user':
      return { kind: 'user', orgId, userId };
    case 'agent':
      return { kind: 'agent', orgId, agentId: input.agentId };
  }
}

const tagsSchema = z.array(z.string().max(60)).max(50);

const createDocSchema = z.object({
  scope: scopeInputSchema,
  type: docType.default('note'),
  title: z.string().trim().min(1).max(MAX_TITLE),
  body: z.string().max(MAX_BODY).default(''),
  tags: tagsSchema.default([]),
  links: z.array(uuid).max(200).default([]),
  message: z.string().max(500).optional(),
});

const updateDocSchema = z.object({
  scope: scopeInputSchema.optional(),
  type: docType.optional(),
  title: z.string().trim().min(1).max(MAX_TITLE).optional(),
  body: z.string().max(MAX_BODY).optional(),
  tags: tagsSchema.optional(),
  links: z.array(uuid).max(200).optional(),
  expectedVersion: z.number().int().positive().optional(),
  message: z.string().max(500).optional(),
});

const memoryOwnerQuery = z.object({ agentId: uuid.optional() });

/** `mode` is optional here (the org default applies when omitted) */
const searchOptions = searchOptionsSchema.extend({ mode: searchOptionsSchema.shape.mode.removeDefault().optional() });

export function registerRoutes(ctx: ModuleContext, k: Knowledge, semantic: SemanticIndex): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };
  const userOnly = { preHandler: auth.requireUser };
  const me = (req: Parameters<typeof auth.user>[0]): Actor => ({ kind: 'user', id: auth.user(req).id });
  const idParam = (req: { params: unknown }) => z.object({ id: uuid }).parse(req.params).id;

  // ---- documents ---------------------------------------------------------------------------------

  app.get('/docs', member, async (req) => {
    const q = z
      .object({
        scope: scopeKind.optional(),
        projectId: uuid.optional(),
        ownerId: uuid.optional(),
        type: docType.optional(),
        tag: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
      })
      .parse(req.query);
    const docs = await k.listDocs({ orgId: auth.org(req).id, viewer: me(req), ...strip(q) });
    return { docs };
  });

  app.get('/search', member, async (req) => {
    const q = z
      .object({
        q: z.string().max(500).default(''),
        scopes: csv(scopeKind),
        types: csv(docType),
        projectId: uuid.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      })
      .merge(searchOptions)
      .parse(req.query);
    const result = await k.searchDetailed({
      orgId: auth.org(req).id,
      viewer: me(req),
      query: q.q,
      ...(q.scopes ? { scopes: q.scopes } : {}),
      ...(q.types ? { types: q.types } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.mode ? { mode: q.mode } : {}),
      ...(q.minScore !== undefined ? { minScore: q.minScore } : {}),
    });
    return result;
  });

  app.get('/tree', member, async (req) => ({ counts: await k.treeCounts(auth.org(req).id, me(req)) }));

  app.get('/tags', member, async (req) => ({ tags: await k.tags(auth.org(req).id, me(req)) }));

  app.post('/docs', member, async (req, reply) => {
    const body = createDocSchema.parse(req.body);
    const user = auth.user(req);
    const doc = await k.write({
      scope: toKnowledgeScope(body.scope, auth.org(req).id, user.id),
      type: body.type,
      title: body.title,
      body: body.body,
      tags: body.tags,
      links: body.links,
      author: { kind: 'user', id: user.id },
      ...(body.message ? { message: body.message } : {}),
    });
    return reply.status(201).send({ doc });
  });

  app.get('/docs/:id', userOnly, async (req) => k.docDetail(idParam(req), me(req)));

  app.patch('/docs/:id', userOnly, async (req) => {
    const id = idParam(req);
    const body = updateDocSchema.parse(req.body);
    const user = auth.user(req);
    const existing = await k.readDoc({ docId: id, viewer: me(req) });
    if (!existing) throw notFound(sm('documentDoesNotExist'));
    const scope = body.scope ? toKnowledgeScope(body.scope, existing.scope.orgId, user.id) : existing.scope;
    const doc = await k.write({
      id,
      scope,
      type: body.type ?? existing.type,
      title: body.title ?? existing.title,
      body: body.body ?? existing.body,
      tags: body.tags ?? existing.tags,
      links: body.links ?? existing.links,
      author: { kind: 'user', id: user.id },
      ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      ...(body.message ? { message: body.message } : {}),
    });
    return { doc };
  });

  app.delete('/docs/:id', userOnly, async (req) => {
    await k.deleteDoc({ docId: idParam(req), actor: me(req) });
    return { ok: true };
  });

  app.get('/docs/:id/versions', userOnly, async (req) => ({ versions: await k.versions(idParam(req), me(req)) }));

  app.post('/docs/:id/versions/:version/restore', userOnly, async (req) => {
    const { id, version } = z.object({ id: uuid, version: z.coerce.number().int().positive() }).parse(req.params);
    return { doc: await k.restoreVersion(id, version, me(req)) };
  });

  // ---- memories ----------------------------------------------------------------------------------

  /**
   * PLQ-414: owner-only memories of an agent (written before the memory became shared) are visible
   * and editable only by the agent's owner (its author when no owner is set); everyone else sees
   * the memories shared with the team.
   */
  async function agentOwnerSees(owner: { kind: 'user' | 'agent'; id: string }, userId: string): Promise<boolean> {
    if (owner.kind !== 'agent') return true;
    const agent = await ctx.services
      .optional('agents')
      ?.getAgent(owner.id)
      .catch(() => null);
    return Boolean(agent && (agent.ownerId ?? agent.authorId) === userId);
  }

  app.get('/memories', member, async (req) => {
    const q = z
      .object({ q: z.string().max(500).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), agentId: uuid.optional() })
      .merge(searchOptions)
      .parse(req.query);
    const org = auth.org(req);
    const owner = q.agentId ? ({ kind: 'agent', id: q.agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    if (!k.canAccessMemories(owner, viewer, 'read')) throw notFound();
    const isOwner = await agentOwnerSees(owner, auth.user(req).id);
    const result = await k.recallDetailed({
      orgId: org.id,
      owner,
      ...(isOwner ? {} : { sharedOnly: true }),
      // PLQ-610: memories from the viewer's own private conversations that wait for their decision
      ...(owner.kind === 'agent' ? { pendingFor: auth.user(req).id } : {}),
      ...(q.q ? { query: q.q } : {}),
      limit: q.limit ?? 200,
      ...(q.mode ? { mode: q.mode } : {}),
      ...(q.minScore !== undefined ? { minScore: q.minScore } : {}),
    });
    return { ...result, canShare: owner.kind === 'agent' && isOwner };
  });

  app.post('/memories', member, async (req, reply) => {
    const body = z.object({ content: z.string().trim().min(1).max(MAX_MEMORY), tags: tagsSchema.default([]) }).parse(req.body);
    const { agentId } = memoryOwnerQuery.parse(req.query);
    const org = auth.org(req);
    const owner = agentId ? ({ kind: 'agent', id: agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    if (!k.canAccessMemories(owner, viewer, 'write') && !(owner.kind === 'agent' && (await agentOwnerSees(owner, auth.user(req).id)))) throw forbidden(sm('noPermissionMemory'));
    const memory = await k.remember({ orgId: org.id, owner, content: body.content, tags: body.tags });
    return reply.status(201).send({ memory });
  });

  /** PLQ-610 (D66): "Save for the team" / "Keep personal" / "Discard"; only the person it waits for decides */
  app.post('/memories/:id/resolve', member, async (req) => {
    const id = idParam(req);
    const body = z.object({ choice: z.enum(PENDING_MEMORY_CHOICES) }).parse(req.body);
    const result = await k.resolvePendingMemory({ orgId: auth.org(req).id, userId: auth.user(req).id, memoryId: id, choice: body.choice });
    if (!result) throw notFound(sm('entryDoesNotExist'));
    return { memory: body.choice === 'discard' ? null : result.memory };
  });

  app.patch('/memories/:id', member, async (req) => {
    const id = idParam(req);
    const body = z.object({ content: z.string().trim().min(1).max(MAX_MEMORY).optional(), tags: tagsSchema.optional(), visibility: z.literal('team').optional() }).parse(req.body);
    const { agentId } = memoryOwnerQuery.parse(req.query);
    const org = auth.org(req);
    const owner = agentId ? ({ kind: 'agent', id: agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    const isOwner = await agentOwnerSees(owner, auth.user(req).id);
    // the agent's owner manages its memory too (PLQ-414), not only admins
    if (!k.canAccessMemories(owner, viewer, 'write') && !(owner.kind === 'agent' && isOwner)) throw notFound();
    // "Share with the team": only the agent's owner shares an owner-only memory (PLQ-414)
    if (body.visibility && (owner.kind !== 'agent' || !isOwner)) throw forbidden(sm('onlyAgentOwnerShareAgentMemory'));
    const memory = await k.updateMemory({ orgId: org.id, owner, memoryId: id, ...strip(body), ...(isOwner ? {} : { sharedOnly: true }) });
    if (!memory) throw notFound(sm('entryDoesNotExist'));
    return { memory };
  });

  app.delete('/memories/:id', member, async (req) => {
    const id = idParam(req);
    const { agentId } = memoryOwnerQuery.parse(req.query);
    const org = auth.org(req);
    const owner = agentId ? ({ kind: 'agent', id: agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    const isOwner = await agentOwnerSees(owner, auth.user(req).id);
    // the agent's owner manages its memory too (PLQ-414), not only admins
    if (!k.canAccessMemories(owner, viewer, 'write') && !(owner.kind === 'agent' && isOwner)) throw notFound();
    if (!(await k.forget({ orgId: org.id, owner, memoryId: id, ...(isOwner ? {} : { sharedOnly: true }) }))) throw notFound(sm('entryDoesNotExist'));
    return { ok: true };
  });

  // ---- rules / guidelines ------------------------------------------------------------------------

  app.get('/projects/:projectId/rules', member, async (req) => {
    const { projectId } = z.object({ projectId: uuid }).parse(req.params);
    const viewer = await k.resolveViewer(me(req), auth.org(req).id);
    return k.rulesOverview(projectId, viewer);
  });

  app.put('/projects/:projectId/rules/disabled', member, async (req) => {
    const { projectId } = z.object({ projectId: uuid }).parse(req.params);
    const { ids } = z.object({ ids: z.array(uuid).max(500) }).parse(req.body);
    const viewer = await k.resolveViewer(me(req), auth.org(req).id);
    return { disabled: await k.setDisabledGuidelines(projectId, ids, viewer) };
  });

  /** exactly what agents get injected (preview) */
  app.get('/guidelines', member, async (req) => {
    const { projectId } = z.object({ projectId: uuid.optional() }).parse(req.query);
    return k.guidelinesFor(projectId ?? null, auth.org(req).id);
  });

  // ---- semantic search (Knowledge → Search) ------------------------------------------------------

  app.get('/semantic', member, async (req) => {
    const org = auth.org(req);
    return { status: await semantic.status(org.id), canManage: org.role === 'owner' || org.role === 'admin' };
  });

  app.put('/semantic/settings', admin, async (req) => {
    const body = z.object({ semanticEnabled: z.boolean() }).parse(req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    const settings = await semantic.setSettings(org.id, body, user.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'knowledge.semantic.settings', data: { semanticEnabled: settings.semanticEnabled } });
    return { settings, status: await semantic.status(org.id) };
  });

  app.post('/semantic/reindex', admin, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    if (!semantic.embedder) throw badRequest(sm('semanticSearchTurnedOffServer'));
    await semantic.reindex(org.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'knowledge.semantic.reindex' });
    return { status: await semantic.status(org.id) };
  });

  // ---- code index (Knowledge → Code) --------------------------------------------------------------

  const isAdmin = (role: string) => role === 'owner' || role === 'admin';
  const orgProject = async (orgId: string, projectId: string) => {
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== orgId) throw notFound(sm('projectDoesNotExist'));
    return project;
  };
  const orgRepo = async (orgId: string, repoId: string) => {
    const repo = await k.code.loadRepo(repoId);
    if (!repo || repo.orgId !== orgId) throw notFound(sm('repositoryDoesNotExist'));
    return repo;
  };
  /** legacy routes (before PLQ-454) name a project: they act on its primary repository */
  const primaryRepo = async (orgId: string, projectId: string) => {
    const project = await orgProject(orgId, projectId);
    const primary = (await ctx.identity.listProjectRepos(project.id)).find((r) => r.primary);
    if (!primary) throw badRequest(sm('projectNoRepositoryAddOneSettings'));
    return orgRepo(orgId, primary.id);
  };
  const projectParam = (req: { params: unknown }) => z.object({ projectId: uuid }).parse(req.params).projectId;
  const repoParam = (req: { params: unknown }) => z.object({ repoId: uuid }).parse(req.params).repoId;

  app.get('/code', member, async (req) => {
    const org = auth.org(req);
    return k.code.overview(org.id, isAdmin(org.role));
  });

  const setRepoEnabled = async (req: Parameters<typeof auth.org>[0], repo: Awaited<ReturnType<typeof orgRepo>>) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = z.object({ enabled: z.boolean() }).parse(req.body);
    if (body.enabled && !k.code.config.enabled) throw badRequest(k.code.config.reason || sm('codeIndexingOffServer'));
    await k.code.setEnabled(repo, body.enabled, user.id);
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'knowledge.code.settings',
      target: repo.id,
      data: { enabled: body.enabled, projectId: repo.projectId, repo: repo.slug },
    });
    return { repo: (await k.code.repoInfo(repo.id))! };
  };
  const syncRepo = async (repo: Awaited<ReturnType<typeof orgRepo>>) => {
    const row = await k.code.loadRow(repo.id);
    if (!row?.enabled) throw badRequest(sm('codeIndexingNotTurnedRepository'));
    k.code.requestSync(repo.id);
    return { repo: (await k.code.repoInfo(repo.id))! };
  };

  // PLQ-454 (D36): per repository
  app.put('/code/repos/:repoId', admin, async (req) => setRepoEnabled(req, await orgRepo(auth.org(req).id, repoParam(req))));
  app.post('/code/repos/:repoId/sync', admin, async (req) => syncRepo(await orgRepo(auth.org(req).id, repoParam(req))));
  // before PLQ-454: per project = its primary repository
  app.put('/code/:projectId', admin, async (req) => setRepoEnabled(req, await primaryRepo(auth.org(req).id, projectParam(req))));
  app.post('/code/:projectId/sync', admin, async (req) => syncRepo(await primaryRepo(auth.org(req).id, projectParam(req))));

  app.get('/code/search', member, async (req) => {
    const q = z
      .object({
        q: z.string().max(300).default(''),
        projectId: uuid.optional(),
        repoId: uuid.optional(),
        repo: z.string().trim().max(200).optional(),
        language: z.string().max(40).optional(),
        path: z.string().max(300).optional(),
        limit: z.coerce.number().int().min(1).max(50).optional(),
      })
      .merge(searchOptions)
      .parse(req.query);
    return k.code.search({
      orgId: auth.org(req).id,
      viewer: me(req),
      query: q.q,
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.repoId ? { repoId: q.repoId } : {}),
      ...(q.repo ? { repo: q.repo } : {}),
      ...(q.language ? { language: q.language } : {}),
      ...(q.path ? { pathPrefix: q.path } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.mode ? { mode: q.mode } : {}),
    });
  });

  app.get('/code/file', member, async (req) => {
    const q = z
      .object({
        projectId: uuid.optional(),
        repoId: uuid.optional(),
        repo: z.string().trim().max(200).optional(),
        path: z.string().min(1).max(1000),
        start: z.coerce.number().int().min(1).optional(),
        end: z.coerce.number().int().min(1).optional(),
      })
      .parse(req.query);
    const file = await k.code.read({
      orgId: auth.org(req).id,
      viewer: me(req),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.repoId ? { repoId: q.repoId } : {}),
      ...(q.repo ? { repo: q.repo } : {}),
      path: q.path,
      ...(q.start ? { startLine: q.start } : {}),
      ...(q.end ? { endLine: q.end } : {}),
    });
    if (!file) throw notFound(sm('fileNotCodeIndex'));
    return { file };
  });

  // ---- MCP info ----------------------------------------------------------------------------------

  app.get('/mcp-info', member, async () => ({
    url: `${ctx.config.baseUrl.replace(/\/+$/, '')}/mcp`,
    serverName: 'hive',
    tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  }));
}

/** drop undefined values (exactOptionalPropertyTypes friendly) */
function strip<T extends Record<string, unknown>>(obj: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as never;
}
