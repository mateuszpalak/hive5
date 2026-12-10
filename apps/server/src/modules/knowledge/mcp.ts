import type { FastifyReply, FastifyRequest } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { CANVAS_MCP_TOOLS, ORG_HEADER, SEARCH_MODES, type Actor, type CanvasDocument, type Id, type KnowledgeScope, type Project } from '@hive/contracts';
import type { AuthUser, ModuleContext } from '../../sdk.ts';
import { HttpError, ServiceUnavailableError, badRequest, forbidden, notFound, sm } from '../../sdk.ts';
import type { Knowledge } from './service.ts';
import { ALL_DOC_TYPES, SCOPE_KINDS } from './types.ts';

/**
 * MCP server "hive" at POST /mcp (streamable HTTP, stateless: one McpServer per request).
 * Auth: `Authorization: Bearer <personal API token>` (Settings → API tokens or Knowledge → MCP).
 * Org: header `x-hive-org` / query `orgId`, else the user's first org.
 */

export interface McpToolContext {
  ctx: ModuleContext;
  k: Knowledge;
  user: AuthUser;
  orgId: Id;
  actor: Actor;
}

interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  input: S;
  readOnly: boolean;
  /**
   * PLQ-640 (D86): the optional module the tool belongs to. While it is off in the token's org the
   * tool is not listed and a call is refused with `module_off`. Absent: always available.
   */
  module?: 'knowledge' | 'canvas';
  run(args: z.output<S>, t: McpToolContext): Promise<string>;
}

function defineTool<S extends z.ZodObject>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

const uuid = z.string().uuid();
const writableScope = z.enum(['org', 'project', 'user']);

function docUrl(t: McpToolContext, id: Id): string {
  return `${t.ctx.config.baseUrl.replace(/\/+$/, '')}/knowledge/doc/${id}`;
}

async function projectNames(t: McpToolContext): Promise<Map<Id, string>> {
  const rows = await t.ctx.db<{ id: Id; name: string }[]>`SELECT id, name FROM projects WHERE org_id = ${t.orgId}`;
  return new Map(rows.map((r) => [r.id, r.name]));
}

function scopeLabel(scope: KnowledgeScope, projects: Map<Id, string>): string {
  switch (scope.kind) {
    case 'org':
      return 'org';
    case 'project':
      return `project:${projects.get(scope.projectId) ?? scope.projectId}`;
    case 'user':
      return 'private';
    case 'agent':
      return `agent:${scope.agentId}`;
  }
}

async function assertProject(t: McpToolContext, projectId: Id): Promise<Project> {
  const project = await t.ctx.identity.getProject(projectId);
  if (!project || project.orgId !== t.orgId) throw notFound(sm('projectDoesNotExist'));
  return project;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

/**
 * Channel canvas (PLAN §15.1 p.11) for the token's user: channel of this org (not a DM), read /
 * write access as in chat (archived channels are read-only). The canvas module being on is checked
 * for every tool with `module: 'canvas'` (PLQ-640, D86).
 */
async function canvasAccess(t: McpToolContext, channelId: Id, mode: 'read' | 'write') {
  const canvas = t.ctx.services.optional('canvas');
  const chat = t.ctx.services.optional('chat');
  if (!canvas || !chat) throw new ServiceUnavailableError('canvas');
  const channel = await chat.getChannel(channelId);
  if (!channel || channel.orgId !== t.orgId || channel.kind === 'dm' || !(await chat.canRead(t.user.id, channelId))) throw notFound(sm('channelDoesNotExist'));
  if (mode === 'write' && !(await chat.canWrite(t.user.id, channelId))) throw forbidden(sm('cannotEditDocumentChannelChannelArchived'));
  return canvas;
}

const canvasView = (c: CanvasDocument) => ({ channelId: c.channelId, title: c.title, revision: c.revision, updatedAt: c.updatedAt, body: c.body });

export const MCP_TOOLS = [
  defineTool({
    name: CANVAS_MCP_TOOLS.get,
    module: 'canvas',
    description: 'Read the channel document (canvas) of a Hive5 channel: shared markdown with its revision number (pass it as expectedRevision to canvas_set).',
    readOnly: true,
    input: z.object({ channelId: uuid }),
    async run(args, t) {
      const canvas = await canvasAccess(t, args.channelId, 'read');
      return json(canvasView(await canvas.get(args.channelId)));
    },
  }),
  defineTool({
    name: CANVAS_MCP_TOOLS.set,
    module: 'canvas',
    description:
      'Replace the channel document (canvas). expectedRevision must be the revision you read; when someone saved in the meantime you get a conflict with the current text; merge and try again.',
    readOnly: false,
    input: z.object({ channelId: uuid, body: z.string().max(300_000), title: z.string().max(200).optional(), expectedRevision: z.number().int().min(0) }),
    async run(args, t) {
      const canvas = await canvasAccess(t, args.channelId, 'write');
      const res = await canvas.set(args.channelId, { body: args.body, expectedRevision: args.expectedRevision, ...(args.title !== undefined ? { title: args.title } : {}) }, t.actor);
      if (!res.ok) {
        return `Conflict: the document already has version ${res.conflict.current.revision} (expected ${args.expectedRevision}). Current content:\n\n${res.conflict.current.body}`;
      }
      return json({ saved: true, revision: res.canvas.revision });
    },
  }),
  defineTool({
    name: CANVAS_MCP_TOOLS.append,
    module: 'canvas',
    description: 'Append markdown to the channel document (canvas): at the end, or at the end of a section (heading text). No revision needed.',
    readOnly: false,
    input: z.object({ channelId: uuid, text: z.string().min(1).max(50_000), section: z.string().max(200).optional() }),
    async run(args, t) {
      const canvas = await canvasAccess(t, args.channelId, 'write');
      if (!canvas.append) throw new ServiceUnavailableError('canvas');
      const doc = await canvas.append(args.channelId, { text: args.text, section: args.section ?? null }, t.actor);
      return json({ saved: true, revision: doc.revision });
    },
  }),
  defineTool({
    name: 'search_knowledge',
    module: 'knowledge',
    description:
      'Search the Hive5 organization knowledge base (notes, PRDs, ADRs, acceptance criteria, guidelines, artifacts). ' +
      'Hybrid by default: keyword (full-text) matches fused with semantic (meaning-based, multilingual PL/EN) matches, so a question ' +
      'in natural language works too. Returns matching documents with snippets; use read_doc to get a full document. ' +
      'An empty query lists recently updated docs.',
    readOnly: true,
    input: z.object({
      query: z.string().max(500).describe('search terms (supports "quoted phrases", OR, -exclusions; prefixes match)'),
      scopes: z.array(z.enum(SCOPE_KINDS)).optional().describe('limit to scopes: org, project, user (your private docs), agent'),
      projectId: uuid.optional().describe('only this project for project-scoped docs (see list_projects)'),
      types: z.array(z.enum(ALL_DOC_TYPES)).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      mode: z.enum(SEARCH_MODES).optional().describe('hybrid (default when available) | fulltext (exact keywords) | semantic (meaning only); falls back to fulltext when the model is unavailable'),
    }),
    async run(args, t) {
      const { hits } = await t.k.searchDetailed({
        orgId: t.orgId,
        viewer: t.actor,
        query: args.query,
        ...(args.scopes ? { scopes: args.scopes } : {}),
        ...(args.projectId ? { projectId: args.projectId } : {}),
        ...(args.types ? { types: args.types } : {}),
        ...(args.mode ? { mode: args.mode } : {}),
        limit: args.limit ?? 10,
      });
      if (hits.length === 0) return 'No results.';
      const projects = await projectNames(t);
      return json(
        hits.map((h) => ({
          id: h.doc.id,
          title: h.doc.title,
          type: h.doc.type,
          scope: scopeLabel(h.doc.scope, projects),
          tags: h.doc.tags,
          version: h.doc.version,
          updatedAt: h.doc.updatedAt,
          snippet: h.snippet,
          ...(h.score !== undefined ? { score: Math.round(h.score * 1000) / 1000 } : {}),
          ...(h.matchedBy ? { matchedBy: h.matchedBy } : {}),
          url: docUrl(t, h.doc.id),
        })),
      );
    },
  }),
  defineTool({
    name: 'read_doc',
    module: 'knowledge',
    description: 'Read a full knowledge document (markdown) by id, including its metadata, links and backlinks.',
    readOnly: true,
    input: z.object({ id: uuid }),
    async run(args, t) {
      const d = await t.k.docDetail(args.id, t.actor);
      const projects = await projectNames(t);
      const meta = [
        `id: ${d.doc.id}`,
        `type: ${d.doc.type}`,
        `scope: ${scopeLabel(d.doc.scope, projects)}`,
        `version: ${d.doc.version}`,
        `author: ${d.authorName}`,
        `updated: ${d.doc.updatedAt}`,
        d.doc.tags.length ? `tags: ${d.doc.tags.join(', ')}` : null,
        d.source === 'marketplace' ? `source: marketplace ${d.sourceSlug}@${d.sourceVersion} (read-only)` : null,
        `url: ${docUrl(t, d.doc.id)}`,
      ].filter(Boolean);
      const rel = (title: string, list: { id: Id; title: string }[]) => (list.length ? `\n\n## ${title}\n${list.map((l) => `- ${l.title} (${l.id})`).join('\n')}` : '');
      return `# ${d.doc.title}\n\n${meta.join('\n')}\n\n---\n\n${d.doc.body}${rel('Links', d.links)}${rel('Backlinks', d.backlinks)}`;
    },
  }),
  defineTool({
    name: 'search_code',
    module: 'knowledge',
    description:
      'Search the source code of Hive5 project repositories (only repositories with code indexing switched on in Knowledge → Code; a project may have several). ' +
      'Keywords match identifiers (camelCase / snake_case parts too), paths and comments; hybrid mode adds meaning-based matches. ' +
      'Returns file path, line range, symbol and a snippet; use read_code to read more lines.',
    readOnly: true,
    input: z.object({
      query: z.string().min(1).max(300).describe('identifier, phrase or a question about the code'),
      projectId: uuid.optional().describe('only this project (see list_projects)'),
      repo: z.string().max(200).optional().describe('only this repository: its slug (with projectId, or unique in the org), GitHub owner/name or id'),
      language: z.string().max(40).optional().describe('language id: ts, tsx, js, python, go, rust, java, markdown, sql, …'),
      path: z.string().max(300).optional().describe('only files under this path prefix, e.g. "apps/server/"'),
      limit: z.number().int().min(1).max(30).optional(),
      mode: z.enum(SEARCH_MODES).optional(),
    }),
    async run(args, t) {
      const res = await t.k.code.search({
        orgId: t.orgId,
        viewer: t.actor,
        query: args.query,
        ...(args.projectId ? { projectId: args.projectId } : {}),
        ...(args.repo ? { repo: args.repo } : {}),
        ...(args.language ? { language: args.language } : {}),
        ...(args.path ? { pathPrefix: args.path } : {}),
        ...(args.mode ? { mode: args.mode } : {}),
        limit: args.limit ?? 10,
      });
      if (res.hits.length === 0) return 'No results in the indexed code (an admin turns code indexing on in Knowledge → Code).';
      return json(
        res.hits.map((h) => ({
          project: h.projectName,
          projectId: h.projectId,
          ...(h.repoSlug ? { repo: h.repoSlug, repoName: h.repoName } : {}),
          path: h.path,
          lines: `${h.startLine}-${h.endLine}`,
          symbol: h.symbol,
          language: h.language,
          commit: h.commit,
          ...(h.score !== undefined ? { score: Math.round(h.score * 1000) / 1000 } : {}),
          ...(h.url ? { url: h.url } : {}),
          snippet: h.snippet,
        })),
      );
    },
  }),
  defineTool({
    name: 'read_code',
    module: 'knowledge',
    description:
      'Read lines of an indexed source file (as of the indexed commit). Use the projectId, repo and path from search_code. ' +
      'Without repo the project primary repository is tried first. At most 400 lines per call.',
    readOnly: true,
    input: z.object({
      projectId: uuid.optional(),
      repo: z.string().max(200).optional().describe('repository slug (with projectId), GitHub owner/name or id'),
      path: z.string().min(1).max(1000),
      startLine: z.number().int().min(1).optional(),
      endLine: z.number().int().min(1).optional(),
    }),
    async run(args, t) {
      const f = await t.k.code.read({
        orgId: t.orgId,
        viewer: t.actor,
        ...(args.projectId ? { projectId: args.projectId } : {}),
        ...(args.repo ? { repo: args.repo } : {}),
        path: args.path,
        ...(args.startLine ? { startLine: args.startLine } : {}),
        ...(args.endLine ? { endLine: args.endLine } : {}),
      });
      if (!f) throw notFound(sm('fileNotCodeIndexProject'));
      return `${f.path} (lines ${f.startLine}-${f.endLine} of ${f.totalLines}, commit ${f.commit.slice(0, 12)})${f.url ? `\n${f.url}` : ''}\n\n${f.content}`;
    },
  }),
  defineTool({
    name: 'write_doc',
    module: 'knowledge',
    description:
      'Create a knowledge document, or update one when `id` is given (omitted fields keep their values). ' +
      'Every write creates a new version. Pass expectedVersion (from read_doc) to avoid overwriting concurrent edits. ' +
      'Link other docs with markdown links to /knowledge/doc/<id> or [[<id>]].',
    readOnly: false,
    input: z.object({
      id: uuid.optional(),
      scope: writableScope.optional().describe('org (whole team), project (needs projectId) or user (private). Required when creating.'),
      projectId: uuid.optional(),
      type: z.enum(ALL_DOC_TYPES).optional().describe('note (default), prd, adr, acceptance_criteria, guideline (admins only), artifact'),
      title: z.string().min(1).max(300).optional(),
      body: z.string().max(500_000).optional().describe('markdown'),
      tags: z.array(z.string().max(60)).max(20).optional(),
      links: z.array(uuid).max(100).optional(),
      expectedVersion: z.number().int().positive().optional(),
      message: z.string().max(500).optional().describe('short change description'),
    }),
    async run(args, t) {
      const toScope = (kind: z.output<typeof writableScope>): KnowledgeScope => {
        if (kind === 'org') return { kind: 'org', orgId: t.orgId };
        if (kind === 'user') return { kind: 'user', orgId: t.orgId, userId: t.user.id };
        if (!args.projectId) throw badRequest(sm('projectScopeNeedsProjectid'));
        return { kind: 'project', orgId: t.orgId, projectId: args.projectId };
      };
      let doc;
      if (args.id) {
        const existing = await t.k.readDoc({ docId: args.id, viewer: t.actor });
        if (!existing) throw notFound(sm('documentDoesNotExist'));
        doc = await t.k.write({
          id: existing.id,
          scope: args.scope ? toScope(args.scope) : existing.scope,
          type: args.type ?? existing.type,
          title: args.title ?? existing.title,
          body: args.body ?? existing.body,
          tags: args.tags ?? existing.tags,
          links: args.links ?? existing.links,
          author: t.actor,
          ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion } : {}),
          ...(args.message ? { message: args.message } : {}),
        });
      } else {
        if (!args.scope) throw badRequest(sm('giveDocumentScopeScope'));
        if (!args.title) throw badRequest(sm('giveDocumentTitleTitle'));
        doc = await t.k.write({
          scope: toScope(args.scope),
          type: args.type ?? 'note',
          title: args.title,
          body: args.body ?? '',
          tags: args.tags ?? [],
          links: args.links ?? [],
          author: t.actor,
          message: args.message ?? 'Created through MCP',
        });
      }
      return json({ id: doc.id, title: doc.title, version: doc.version, url: docUrl(t, doc.id) });
    },
  }),
  defineTool({
    name: 'remember',
    description: 'Save a short fact, preference or decision to your personal Hive5 memory (private to you; injected into agents acting on your behalf).',
    readOnly: false,
    input: z.object({ content: z.string().min(1).max(20_000), tags: z.array(z.string().max(60)).max(20).optional() }),
    async run(args, t) {
      const memory = await t.k.remember({ orgId: t.orgId, owner: { kind: 'user', id: t.user.id }, content: args.content, tags: args.tags ?? [] });
      return json({ id: memory.id, saved: true });
    },
  }),
  defineTool({
    name: 'recall',
    description: 'Search your personal Hive5 memory (hybrid: keywords + meaning). Without a query returns the most recent entries.',
    readOnly: true,
    input: z.object({ query: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() }),
    async run(args, t) {
      const items = await t.k.recall({ orgId: t.orgId, owner: { kind: 'user', id: t.user.id }, ...(args.query ? { query: args.query } : {}), limit: args.limit ?? 20 });
      if (items.length === 0) return 'No entries.';
      return json(items.map((m) => ({ id: m.id, content: m.content, tags: m.tags, createdAt: m.createdAt })));
    },
  }),
  defineTool({
    name: 'get_guidelines',
    description: 'Organization-wide guidelines merged with the project rules: the same instructions Hive5 agents follow.',
    readOnly: true,
    input: z.object({ projectId: uuid.optional() }),
    async run(args, t) {
      if (args.projectId) await assertProject(t, args.projectId);
      const { text } = await t.k.guidelinesFor(args.projectId ?? null, t.orgId);
      return text || 'No guidelines.';
    },
  }),
  defineTool({
    name: 'list_projects',
    description: 'List projects of the organization (ids are used by search_knowledge, write_doc and list_tasks).',
    readOnly: true,
    input: z.object({ includeArchived: z.boolean().optional() }),
    async run(args, t) {
      const rows = await t.ctx.db<Pick<Project, 'id' | 'name' | 'slug' | 'description' | 'archivedAt'>[]>`
        SELECT id, name, slug, description, archived_at FROM projects
        WHERE org_id = ${t.orgId} ${args.includeArchived ? t.ctx.db`` : t.ctx.db`AND archived_at IS NULL`}
        ORDER BY name`;
      if (rows.length === 0) return 'No projects.';
      return json(rows);
    },
  }),
  defineTool({
    name: 'list_tasks',
    description: 'List tasks of a project from the Hive5 kanban board.',
    readOnly: true,
    input: z.object({
      projectId: uuid,
      status: z.string().max(60).optional().describe('backlog, todo, in_progress, in_review, done …'),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    async run(args, t) {
      await assertProject(t, args.projectId);
      const tasks = t.ctx.services.optional('tasks');
      if (!tasks) throw new ServiceUnavailableError('tasks');
      const limit = args.limit ?? 50;
      const all = await tasks.listTasks({ projectId: args.projectId, orgId: t.orgId, ...(args.status ? { status: [args.status] } : {}), limit });
      const list = all.filter((x) => !args.status || x.status === args.status).slice(0, limit);
      if (list.length === 0) return 'No tasks.';
      return json(
        list.map((x) => ({
          id: x.id,
          number: x.number,
          title: x.title,
          status: x.status,
          priority: x.priority,
          assignee: x.assignee,
          labels: x.labels,
          updatedAt: x.updatedAt,
        })),
      );
    },
  }),
];

export function errorText(err: unknown): string {
  if (err instanceof HttpError) return err.message;
  if (err instanceof ServiceUnavailableError) return 'This feature is temporarily unavailable (the module is not running).';
  if (err instanceof z.ZodError) return `Invalid data: ${err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`;
  return 'Server error';
}

/** PLQ-640 (D86): the tool's module is on in the org (no modules service, e.g. a unit test: on). */
async function moduleOn(t: McpToolContext, moduleId: string): Promise<boolean> {
  return (await t.ctx.services.optional('modules')?.isEnabled(t.orgId, moduleId)) ?? true;
}

/** `modulesOff`: optional modules that are off in the org; their tools are not listed (D86). */
export function buildMcpServer(t: McpToolContext, version: string, modulesOff: ReadonlySet<string> = new Set()): McpServer {
  const server = new McpServer(
    { name: 'hive', version },
    {
      instructions:
        'Hive5 is the shared brain of the team: search the knowledge base before making assumptions, ' +
        'record decisions (ADR), requirements (PRD) and useful findings with write_doc, and keep personal facts with remember/recall.',
    },
  );
  for (const tool of MCP_TOOLS as ToolDef[]) {
    if (tool.module && modulesOff.has(tool.module)) continue;
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.input, annotations: { readOnlyHint: tool.readOnly, openWorldHint: false } }, (async (args: unknown) => {
      try {
        // the switch may change while a client keeps the tool list
        if (tool.module && !(await moduleOn(t, tool.module))) throw new HttpError(404, 'module_off', sm('moduleOff', { module: tool.module }), { module: tool.module });
        const text = await tool.run(args as never, t);
        return { content: [{ type: 'text', text }] };
      } catch (err) {
        if (!(err instanceof HttpError) && !(err instanceof ServiceUnavailableError) && !(err instanceof z.ZodError)) {
          t.ctx.log.error({ err, tool: tool.name }, 'MCP tool failed');
        }
        return { content: [{ type: 'text', text: errorText(err) }], isError: true };
      }
    }) as never);
  }
  return server;
}

function rpcError(reply: FastifyReply, status: number, message: string, code = -32001) {
  if (status === 401) reply.header('www-authenticate', 'Bearer realm="hive"');
  return reply.status(status).send({ jsonrpc: '2.0', error: { code, message }, id: null });
}

/** Only `Authorization: Bearer`; never the session cookie (no CSRF surface). */
export function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  const m = header ? /^Bearer\s+(\S+)\s*$/i.exec(header) : null;
  return m?.[1] ?? null;
}

export function registerMcp(ctx: ModuleContext, k: Knowledge, version: string): void {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  async function resolveOrg(req: FastifyRequest, userId: Id): Promise<Id | null> {
    const header = req.headers[ORG_HEADER];
    const query = (req.query ?? {}) as Record<string, unknown>;
    const candidate = (typeof header === 'string' && header) || (typeof query['orgId'] === 'string' && query['orgId']) || null;
    if (candidate) {
      if (!UUID_RE.test(candidate)) return null;
      return (await ctx.auth.getOrgRole(userId, candidate)) ? candidate : null;
    }
    const [first] = await ctx.db<{ orgId: Id }[]>`SELECT org_id FROM org_members WHERE user_id = ${userId} ORDER BY joined_at LIMIT 1`;
    return first?.orgId ?? null;
  }

  ctx.rootApp.post('/mcp', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
    const token = bearerToken(req);
    if (!token) return rpcError(reply, 401, 'Missing token: use the header Authorization: Bearer <Hive5 API token>');
    const user = await ctx.auth.verifyToken(token);
    if (!user) return rpcError(reply, 401, 'The token is invalid, expired or revoked');
    const orgId = await resolveOrg(req, user.id);
    if (!orgId) return rpcError(reply, 403, 'You are not a member of this organization');

    const modulesOff = new Set((await ctx.services.optional('modules')?.offIds(orgId)) ?? []);
    const server = buildMcpServer({ ctx, k, user, orgId, actor: { kind: 'user', id: user.id } }, version, modulesOff);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on('close', () => {
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      ctx.log.error({ err }, 'MCP request failed');
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { 'content-type': 'application/json' });
        reply.raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Server error' }, id: null }));
      }
    }
  });

  // Stateless server: no SSE stream / sessions.
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('allow', 'POST');
    return rpcError(reply, 405, 'Method not allowed; the Hive5 MCP server is stateless (POST only)', -32000);
  };
  ctx.rootApp.get('/mcp', notAllowed);
  ctx.rootApp.delete('/mcp', notAllowed);
}
