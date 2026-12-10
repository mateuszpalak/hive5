import { z } from 'zod';
import type { Id, KnowledgeDoc, KnowledgeScope, KnowledgeSearchInput, KnowledgeWriteInput } from '@hive/contracts';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { NO_AGENT_MEMORY, NO_PERSONAL_MEMORY, fail, ok, unavailable, type ToolDomain, type ToolScope } from './shared.ts';

type ScopeKind = 'org' | 'project' | 'user' | 'agent';

const KNOWLEDGE_OFF = 'The knowledge base is turned off in this organization.';
const KNOWLEDGE_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const;
const UUID_REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function docSummary(doc: KnowledgeDoc) {
  return { id: doc.id, title: doc.title, type: doc.type, scope: doc.scope.kind, tags: doc.tags, version: doc.version, updatedAt: doc.updatedAt };
}

export function canAgentRead(doc: KnowledgeDoc, orgId: Id, agentId: Id, actingUserId: Id): boolean {
  if (doc.scope.orgId !== orgId) return false;
  if (doc.scope.kind === 'user') return doc.scope.userId === actingUserId;
  if (doc.scope.kind === 'agent') return doc.scope.agentId === agentId;
  return true;
}

function knowledgeAccess({ c, caps, defaultProjectId }: ToolScope) {
  const allowedScopes = (['org', 'project', 'user', 'agent'] as const).filter((k) => (k === 'user' ? caps.personalMemory : k === 'agent' ? caps.agentPrivateMemory : true));
  const scopeRefusal = (kind: ScopeKind): string | null => (kind === 'user' && !caps.personalMemory ? NO_PERSONAL_MEMORY : kind === 'agent' && !caps.agentPrivateMemory ? NO_AGENT_MEMORY : null);
  const docAllowed = (doc: KnowledgeDoc): boolean => scopeRefusal(doc.scope.kind as 'org') === null;
  const scopeFor = (kind: ScopeKind, projectId?: Id): KnowledgeScope | string => {
    switch (kind) {
      case 'org':
        return { kind: 'org', orgId: c.orgId };
      case 'project': {
        const pid = projectId ?? defaultProjectId;
        return pid ? { kind: 'project', orgId: c.orgId, projectId: pid } : 'No project; give projectId or choose the org scope.';
      }
      case 'user':
        return { kind: 'user', orgId: c.orgId, userId: c.actingUserId };
      case 'agent':
        return { kind: 'agent', orgId: c.orgId, agentId: c.agent.id };
    }
  };
  return { allowedScopes, scopeRefusal, docAllowed, scopeFor };
}

function searchKnowledge(s: ToolScope): ToolDefinition {
  const { c, agentActor, defaultProjectId, moduleOff } = s;
  const { allowedScopes, scopeRefusal, docAllowed } = knowledgeAccess(s);
  return defineTool({
    name: 'search_knowledge',
    description:
      'Search the organization knowledge base (notes, PRDs, ADRs, acceptance criteria, rules). Hybrid search by default: keywords + meaning (when the organization has semantic search turned on). Returns titles, snippets, document ids and relevance.',
    readOnly: true,
    inputSchema: z.object({
      query: z.string().min(1).describe('the query: keywords or a description of what you look for, in your own words'),
      mode: z.enum(['hybrid', 'fulltext', 'semantic']).optional().describe('mode: hybrid (default), fulltext = keywords only, semantic = meaning only'),
      scopes: z
        .array(z.enum(['org', 'project', 'user', 'agent']))
        .optional()
        .describe('knowledge scopes (by default all available ones)'),
      projectId: z.string().uuid().optional(),
      types: z.array(z.enum(KNOWLEDGE_TYPES)).optional(),
      limit: z.number().int().min(1).max(20).default(8),
    }),
    handler: async (input) => {
      const knowledge = c.services.optional('knowledge');
      if (!knowledge) return unavailable('knowledge');
      if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
      const projectId = input.projectId ?? defaultProjectId;
      const restricted = allowedScopes.length < 4;
      const scopes = input.scopes ? input.scopes.filter((k) => (allowedScopes as readonly string[]).includes(k)) : restricted ? [...allowedScopes] : undefined;
      if (scopes && scopes.length === 0) return fail(scopeRefusal(input.scopes![0]!) ?? NO_AGENT_MEMORY);
      const search: KnowledgeSearchInput & { actingUserId?: Id } = {
        orgId: c.orgId,
        query: input.query,
        viewer: agentActor,
        actingUserId: c.actingUserId,
        limit: input.limit,
        ...(scopes ? { scopes } : {}),
        ...(projectId ? { projectId } : {}),
        ...(input.types ? { types: [...input.types] } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
      };
      const hits = (await knowledge.search(search)).filter((h) => docAllowed(h.doc));
      return ok({
        results: hits.map((h) => ({
          ...docSummary(h.doc),
          snippet: h.snippet,
          ...(typeof h.score === 'number' ? { score: Math.round(h.score * 1000) / 1000 } : {}),
          ...(h.matchedBy?.length ? { matchedBy: h.matchedBy } : {}),
        })),
      });
    },
  });
}

function readKnowledge(s: ToolScope): ToolDefinition {
  const { c, agentActor, moduleOff } = s;
  const { scopeRefusal, docAllowed } = knowledgeAccess(s);
  return defineTool({
    name: 'read_knowledge',
    description: 'Read the full content of a knowledge document by id (from search_knowledge).',
    readOnly: true,
    inputSchema: z.object({ id: z.string().uuid() }),
    handler: async ({ id }) => {
      const k = c.services.optional('knowledge');
      if (!k) return unavailable('knowledge');
      if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
      const doc = await k.readDoc({ docId: id, viewer: agentActor, actingUserId: c.actingUserId });
      if (!doc || !canAgentRead(doc, c.orgId, c.agent.id, c.actingUserId)) return fail('Document not found or no access.');
      if (!docAllowed(doc)) return fail(scopeRefusal(doc.scope.kind as 'org') ?? 'No access.');
      return ok({ ...docSummary(doc), body: doc.body, links: doc.links });
    },
  });
}

function searchCode(s: ToolScope): ToolDefinition {
  const { c, agentActor, defaultProjectId, moduleOff } = s;
  return defineTool({
    name: 'search_code',
    description:
      'Search the code of the project repositories (only repositories with code indexing turned on in Knowledge → Code; a project can have several repositories). Matches identifiers (also camelCase/snake_case parts), paths and comments; the hybrid mode adds meaning matching. Returns the path, line range, symbol and snippet; read_code gives more lines.',
    readOnly: true,
    inputSchema: z.object({
      query: z.string().min(1).describe('an identifier, a phrase or a question about the code'),
      projectId: z.string().uuid().optional().describe('by default the project of the current task/agent'),
      repo: z.string().max(200).optional().describe('only this project repository: slug from the repository map, owner/name from GitHub or id; by default all indexed repositories of the project'),
      language: z.string().max(40).optional().describe('np. ts, tsx, python, go, rust, markdown, sql'),
      path: z.string().max(300).optional().describe('only files under this path, e.g. "apps/server/"'),
      mode: z.enum(['hybrid', 'fulltext', 'semantic']).optional(),
      limit: z.number().int().min(1).max(20).default(8),
    }),
    handler: async (input) => {
      const knowledge = c.services.optional('knowledge');
      if (!knowledge?.searchCode) return unavailable('knowledge');
      if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
      const projectId = input.projectId ?? (input.repo && UUID_REF.test(input.repo) ? undefined : defaultProjectId);
      let res;
      try {
        res = await knowledge.searchCode({
          orgId: c.orgId,
          query: input.query,
          viewer: agentActor,
          actingUserId: c.actingUserId,
          limit: input.limit,
          ...(projectId ? { projectId } : {}),
          ...(input.repo ? { repo: input.repo } : {}),
          ...(input.language ? { language: input.language } : {}),
          ...(input.path ? { pathPrefix: input.path } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'Could not search the code.');
      }
      return ok({
        results: res.hits.map((h) => ({
          projectId: h.projectId,
          ...(h.repoSlug ? { repo: h.repoSlug } : {}),
          path: h.path,
          lines: `${h.startLine}-${h.endLine}`,
          symbol: h.symbol,
          language: h.language,
          snippet: h.snippet,
          ...(typeof h.score === 'number' ? { score: Math.round(h.score * 1000) / 1000 } : {}),
          ...(h.url ? { url: h.url } : {}),
        })),
        ...(res.hits.length === 0 ? { note: 'No results; the code of this project may not be indexed (Knowledge → Code).' } : {}),
      });
    },
  });
}

function readCode(s: ToolScope): ToolDefinition {
  const { c, agentActor, defaultProjectId, moduleOff } = s;
  return defineTool({
    name: 'read_code',
    description:
      'Read lines of an indexed file from a project repository (the state of the indexed commit; max 400 lines). Take projectId, repo and path from search_code. Without repo the main project repository is searched first.',
    readOnly: true,
    inputSchema: z.object({
      projectId: z.string().uuid().optional().describe('by default the project of the current task/agent'),
      repo: z.string().max(200).optional().describe('repository slug from search_code, owner/name from GitHub or id'),
      path: z.string().min(1).max(1000),
      startLine: z.number().int().min(1).optional(),
      endLine: z.number().int().min(1).optional(),
    }),
    handler: async (input) => {
      const knowledge = c.services.optional('knowledge');
      if (!knowledge?.readCode) return unavailable('knowledge');
      if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
      const projectId = input.projectId ?? (input.repo && UUID_REF.test(input.repo) ? undefined : defaultProjectId);
      if (!projectId && !input.repo) return fail('Give projectId or the file repo (from search_code).');
      let file;
      try {
        file = await knowledge.readCode({
          orgId: c.orgId,
          viewer: agentActor,
          actingUserId: c.actingUserId,
          ...(projectId ? { projectId } : {}),
          ...(input.repo ? { repo: input.repo } : {}),
          path: input.path,
          ...(input.startLine ? { startLine: input.startLine } : {}),
          ...(input.endLine ? { endLine: input.endLine } : {}),
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'Could not read the file.');
      }
      if (!file) return fail('The file is not in the code index of this project.');
      return ok(file);
    },
  });
}

function writeKnowledge(s: ToolScope): ToolDefinition {
  const { c, agentActor, moduleOff } = s;
  const { scopeRefusal, scopeFor } = knowledgeAccess(s);
  return defineTool({
    name: 'write_knowledge',
    description: 'Save or update a document in the knowledge base (give id to update). Use it for decisions, requirements, agreements and work artifacts.',
    inputSchema: z.object({
      id: z.string().uuid().optional(),
      title: z.string().min(1).max(300),
      body: z.string().min(1).max(200_000).describe('content in markdown'),
      type: z.enum(KNOWLEDGE_TYPES).default('note'),
      scope: z.enum(['org', 'project', 'user', 'agent']).default('project'),
      projectId: z.string().uuid().optional(),
      tags: z.array(z.string().max(40)).max(20).default([]),
    }),
    handler: async (input) => {
      const knowledge = c.services.optional('knowledge');
      if (!knowledge) return unavailable('knowledge');
      if (await moduleOff('knowledge')) return fail(KNOWLEDGE_OFF);
      const refused = scopeRefusal(input.scope);
      if (refused) return fail(refused);
      let scope = scopeFor(input.scope, input.projectId);
      if (typeof scope === 'string') {
        if (input.scope !== 'project') return fail(scope);
        scope = { kind: 'org', orgId: c.orgId };
      }
      const write: KnowledgeWriteInput & { actingUserId?: Id } = {
        scope,
        type: input.type,
        title: input.title,
        body: input.body,
        tags: input.tags,
        author: agentActor,
        actingUserId: c.actingUserId,
        ...(input.id ? { id: input.id } : {}),
      };
      const doc = await knowledge.write(write);
      return ok({ saved: docSummary(doc) });
    },
  });
}

export const knowledgeTools: ToolDomain = {
  module: 'knowledge',
  tools: (s) => [searchKnowledge(s), readKnowledge(s), searchCode(s), readCode(s), writeKnowledge(s)],
};
