import type {
  Actor,
  Audience,
  Id,
  KnowledgeDoc,
  KnowledgeDocType,
  KnowledgeScope,
  KnowledgeSearchHit,
  KnowledgeSearchInput,
  KnowledgeWriteInput,
  MemoryItem,
  MemoryVisibility,
  PendingMemoryChoice,
  SearchMode,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound, sm } from '../../sdk.ts';
import { canAccessMemories, canDelete, canEdit, canRead, canWriteScope, visibility, type Viewer, type Visibility } from './access.ts';
import { syncMarketplaceGuidelines } from './guidelines.ts';
import { HEADLINE_OPTIONS, cleanSnippet, excerpt, mergeLinks, normalizeTags, prefixTsQuery, renderGuidelines } from './text.ts';
import { toActor, toDoc, toScope, type Row } from './mapping.ts';
import type { SemanticIndex, SemanticUnavailable } from './semantic/index.ts';
import { fuseRrf } from './semantic/rrf.ts';
import { createCodeIndex } from './code/index.ts';
import { ALL_DOC_TYPES, type DocRow, type DocSummary, type DocVersion, type KnowledgeServiceImpl, type ScopeKind } from './types.ts';

export const MAX_TITLE = 300;
export const MAX_BODY = 500_000;
export const MAX_MEMORY = 20_000;

const DOC_COLS = `d.id, d.org_id, d.scope_kind, d.project_id, d.user_id, d.agent_id, d.type, d.title, d.body, d.tags,
  d.author_kind, d.author_id, d.version, d.source, d.source_slug, d.source_version, d.created_at, d.updated_at,
  coalesce(ARRAY(SELECT l.to_doc_id FROM knowledge_links l WHERE l.from_doc_id = d.id ORDER BY l.created_at, l.to_doc_id), '{}') AS links`;
const SUMMARY_COLS = DOC_COLS.replace('d.body,', 'left(d.body, 800) AS body,');
const MEMORY_COLS = 'id, org_id, owner_kind, owner_id, content, tags, created_at, visibility, project_id, source_run_id, pending_user_id';

type MemoryRow = {
  id: Id;
  orgId: Id;
  ownerKind: 'user' | 'agent';
  ownerId: Id;
  content: string;
  tags: string[];
  createdAt: string;
  visibility: MemoryVisibility;
  projectId: Id | null;
  sourceRunId: Id | null;
  pendingUserId: Id | null;
};

export interface ListDocsInput {
  orgId: Id;
  viewer: Actor;
  actingUserId?: Id;
  scope?: ScopeKind;
  projectId?: Id;
  /** user-scope docs of this user / agent-scope docs of this agent */
  ownerId?: Id;
  type?: KnowledgeDocType;
  tag?: string;
  limit?: number;
}

export interface DocDetail {
  doc: KnowledgeDoc;
  source: DocRow['source'];
  sourceSlug: string | null;
  sourceVersion: string | null;
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  links: DocSummary[];
  backlinks: DocSummary[];
}

export interface RulesOverview {
  projectId: Id;
  orgGuidelines: (DocSummary & { enabled: boolean })[];
  projectRules: DocSummary[];
  text: string;
  canManage: boolean;
}

export type Knowledge = ReturnType<typeof createKnowledgeService>;

function toMemory(r: MemoryRow): MemoryItem {
  return {
    id: r.id,
    orgId: r.orgId,
    owner: { kind: r.ownerKind, id: r.ownerId },
    content: r.content,
    tags: r.tags,
    createdAt: r.createdAt,
    visibility: r.visibility,
    projectId: r.projectId,
    sourceRunId: r.sourceRunId,
    pendingFor: r.pendingUserId,
  };
}

/**
 * PLQ-610: recall ranks the current project's memories first, then memories without a project,
 * then other projects' (a ranking, never a filter). Stable: keeps the relevance order inside a tier.
 */
export function rankByProject<T extends { projectId?: Id | null }>(items: T[], projectId: Id | undefined): T[] {
  if (!projectId) return items;
  const tier = (m: T) => (m.projectId === projectId ? 0 : m.projectId ? 2 : 1);
  return items
    .map((m, i) => ({ m, i }))
    .sort((a, b) => tier(a.m) - tier(b.m) || a.i - b.i)
    .map((x) => x.m);
}

function scopeColumns(scope: KnowledgeScope): { scopeKind: ScopeKind; projectId: Id | null; userId: Id | null; agentId: Id | null } {
  return {
    scopeKind: scope.kind,
    projectId: scope.kind === 'project' ? scope.projectId : null,
    userId: scope.kind === 'user' ? scope.userId : null,
    agentId: scope.kind === 'agent' ? scope.agentId : null,
  };
}

export function docAudience(doc: { scope: KnowledgeScope }): Audience {
  return doc.scope.kind === 'user' ? { users: [doc.scope.userId] } : { org: doc.scope.orgId };
}

function memoryAudience(m: MemoryItem): Audience {
  return m.owner.kind === 'user' ? { users: [m.owner.id] } : { org: m.orgId };
}

function clampLimit(limit: number | undefined, def: number, max: number): number {
  if (!limit || !Number.isFinite(limit)) return def;
  return Math.max(1, Math.min(max, Math.floor(limit)));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SearchResult {
  hits: KnowledgeSearchHit[];
  /** mode actually used */
  mode: SearchMode;
  /** set when semantic/hybrid was asked for but full-text was used */
  fallback: SemanticUnavailable | null;
}

export interface RecallResult {
  memories: MemoryItem[];
  mode: SearchMode;
  fallback: SemanticUnavailable | null;
}

interface RetrievalPlan {
  mode: SearchMode;
  vector: string | null;
  minSimilarity: number;
  fallback: SemanticUnavailable | null;
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/**
 * @param semantic embedding index (semantic + hybrid search); without it search is full-text only
 */
export function createKnowledgeService(ctx: ModuleContext, semantic: SemanticIndex | null = null) {
  const { db } = ctx;

  // ---- helpers ----------------------------------------------------------------------------------

  async function resolveViewer(actor: Actor, orgId: Id, actingUserId?: Id): Promise<Viewer> {
    const role = actor.kind === 'user' ? await ctx.auth.getOrgRole(actor.id, orgId) : null;
    let acting: Id | undefined;
    if (actor.kind === 'agent' && actingUserId && (await ctx.auth.getOrgRole(actingUserId, orgId))) acting = actingUserId;
    return { actor, orgId, role, actingUserId: acting };
  }

  function visibleSql(sql: Queryable, vis: Visibility) {
    if (vis.all) return sql`TRUE`;
    const agents = vis.agentIds === 'all' ? sql`TRUE` : sql`d.agent_id = ANY(${vis.agentIds}::uuid[])`;
    return sql`(d.scope_kind IN ('org', 'project')
      OR (d.scope_kind = 'user' AND d.user_id = ANY(${vis.userIds}::uuid[]))
      OR (d.scope_kind = 'agent' AND ${agents}))`;
  }

  async function loadRow(sql: Queryable, docId: Id, lock = false): Promise<Row | null> {
    if (!UUID_RE.test(docId)) return null;
    const rows = await sql.unsafe<Row[]>(`SELECT ${DOC_COLS} FROM knowledge_docs d WHERE d.id = $1 ${lock ? 'FOR UPDATE OF d' : ''}`, [docId]);
    return rows[0] ?? null;
  }

  /** Display names for authors (users from core, agents via the agents service when present). */
  async function authorNames(actors: Actor[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const userIds = [...new Set(actors.filter((a) => a.kind === 'user').map((a) => a.id!))];
    const agentIds = [...new Set(actors.filter((a) => a.kind === 'agent').map((a) => a.id!))];
    if (userIds.length) {
      const rows = await db<{ id: Id; name: string }[]>`SELECT id, name FROM users WHERE id = ANY(${userIds}::uuid[])`;
      for (const r of rows) names.set(`user:${r.id}`, r.name);
    }
    const agents = ctx.services.optional('agents');
    for (const id of agentIds) {
      let name = 'Agent';
      try {
        name = (await agents?.getAgent(id))?.name ?? 'Agent';
      } catch (err) {
        ctx.log.debug({ err, agentId: id }, 'agent name lookup failed');
      }
      names.set(`agent:${id}`, name);
    }
    return names;
  }

  function nameOf(names: Map<string, string>, a: Actor): string {
    if (a.kind === 'system') return 'Hive5';
    return names.get(`${a.kind}:${a.id}`) ?? (a.kind === 'agent' ? 'Agent' : 'Unknown user');
  }

  async function summarize(rows: Row[]): Promise<DocSummary[]> {
    const docs = rows.map(toDoc);
    const names = await authorNames(docs.map((d) => d.author));
    return docs.map((d, i) => {
      const { body, ...rest } = d;
      return { ...rest, excerpt: excerpt(body), source: rows[i]!.source, authorName: nameOf(names, d.author) };
    });
  }

  async function validateScope(scope: KnowledgeScope): Promise<void> {
    if (!UUID_RE.test(scope.orgId)) throw badRequest(sm('invalidOrganization'));
    if (scope.kind === 'project') {
      const project = UUID_RE.test(scope.projectId) ? await ctx.identity.getProject(scope.projectId) : null;
      if (!project || project.orgId !== scope.orgId) throw badRequest(sm('projectDoesNotExistOrganization'));
    } else if (scope.kind === 'user') {
      if (!UUID_RE.test(scope.userId) || !(await ctx.auth.getOrgRole(scope.userId, scope.orgId))) throw badRequest(sm('userNotMemberOrganization'));
    } else if (scope.kind === 'agent') {
      if (!UUID_RE.test(scope.agentId)) throw badRequest(sm('invalidAgent'));
    }
  }

  /** keep only ids of existing docs in the same org */
  async function validLinks(sql: Queryable, orgId: Id, ids: Id[]): Promise<Id[]> {
    const candidates = ids.filter((id) => UUID_RE.test(id));
    if (candidates.length === 0) return [];
    const rows = await sql<{ id: Id }[]>`SELECT id FROM knowledge_docs WHERE org_id = ${orgId} AND id = ANY(${candidates}::uuid[])`;
    const ok = new Set(rows.map((r) => r.id));
    return candidates.filter((id) => ok.has(id));
  }

  async function replaceLinks(sql: Queryable, docId: Id, links: Id[]): Promise<void> {
    await sql`DELETE FROM knowledge_links WHERE from_doc_id = ${docId}`;
    // keep order through created_at offsets
    for (const [i, to] of links.entries()) {
      await sql`INSERT INTO knowledge_links (from_doc_id, to_doc_id, created_at)
        VALUES (${docId}, ${to}, now() + make_interval(secs => ${i / 1000})) ON CONFLICT DO NOTHING`;
    }
  }

  async function insertVersion(sql: Queryable, r: { id: Id; version: number; type: string; title: string; body: string; tags: string[] }, author: Actor, message: string) {
    await sql`INSERT INTO knowledge_doc_versions (doc_id, version, type, title, body, tags, author_kind, author_id, message)
      VALUES (${r.id}, ${r.version}, ${r.type}, ${r.title}, ${r.body}, ${r.tags}::text[], ${author.kind}, ${author.id ?? null}, ${message.slice(0, 500)})`;
  }

  function validateContent(input: { title: string; body: string; type: KnowledgeDocType }) {
    const title = input.title.trim();
    if (!title) throw badRequest(sm('titleRequired'));
    if (title.length > MAX_TITLE) throw badRequest(sm('titleMostCharacters', { MAX_TITLE }));
    if (input.body.length > MAX_BODY) throw badRequest(sm('documentTooLarge'));
    if (!(ALL_DOC_TYPES as readonly string[]).includes(input.type)) throw badRequest(sm('unknownDocumentType'));
    return title;
  }

  async function emitDoc(doc: KnowledgeDoc, change: 'created' | 'updated' | 'deleted') {
    await ctx.bus.emit('knowledge.doc.changed', { doc, change }, { audience: docAudience(doc) });
    if (doc.type === 'guideline') {
      await ctx.bus.emit('knowledge.rules.changed', { orgId: doc.scope.orgId, projectId: doc.scope.kind === 'project' ? doc.scope.projectId : null }, { audience: { org: doc.scope.orgId } });
    }
  }

  async function disabledGuidelines(projectId: Id): Promise<Id[]> {
    const [row] = await db<{ disabledGuidelineIds: Id[] }[]>`SELECT disabled_guideline_ids FROM knowledge_project_settings WHERE project_id = ${projectId}`;
    return row?.disabledGuidelineIds ?? [];
  }

  async function syncGuidelines(orgId: Id): Promise<void> {
    try {
      const changed = await syncMarketplaceGuidelines(ctx, orgId);
      for (const c of changed) await emitDoc(c.doc, c.change);
    } catch (err) {
      ctx.log.warn({ err, orgId }, 'syncing marketplace guidelines failed');
    }
  }

  // ---- retrieval mode ----------------------------------------------------------------------------

  /** Mode asked for, or the org default: hybrid when semantic search is on, else full-text. */
  async function requestedMode(orgId: Id, mode: SearchMode | undefined): Promise<SearchMode> {
    if (mode) return mode;
    return semantic && (await semantic.isEnabled(orgId)) ? 'hybrid' : 'fulltext';
  }

  /** Query vector for semantic/hybrid, or the full-text fallback (with the reason). */
  async function retrievalPlan(orgId: Id, query: string, mode: SearchMode): Promise<RetrievalPlan> {
    if (mode === 'fulltext') return { mode, vector: null, minSimilarity: 1, fallback: null };
    if (!semantic) return { mode: 'fulltext', vector: null, minSimilarity: 1, fallback: 'server-disabled' };
    const q = await semantic.queryVector(orgId, query);
    if (!q.ok) return { mode: 'fulltext', vector: null, minSimilarity: 1, fallback: q.reason };
    return { mode, vector: q.vector, minSimilarity: q.minSimilarity, fallback: null };
  }

  // ---- service -----------------------------------------------------------------------------------

  const code = createCodeIndex(ctx, semantic, resolveViewer);

  /** PLQ-414: an owner-only agent memory goes only to the agent's owner (not the whole org) */
  async function memoryAudienceOf(m: MemoryItem): Promise<Audience> {
    // PLQ-610: a memory from a private conversation is seen only by the person who decides it
    if (m.visibility === 'pending') return { users: m.pendingFor ? [m.pendingFor] : [] };
    if (m.owner.kind !== 'agent' || m.visibility !== 'owner') return memoryAudience(m);
    const agent = await ctx.services
      .optional('agents')
      ?.getAgent(m.owner.id)
      .catch(() => null);
    const ownerId = agent ? (agent.ownerId ?? agent.authorId) : null;
    return { users: ownerId ? [ownerId] : [] };
  }

  const service = {
    resolveViewer,
    syncGuidelines,

    async search(input: KnowledgeSearchInput): Promise<KnowledgeSearchHit[]> {
      return (await service.searchDetailed(input)).hits;
    },

    /**
     * Search with retrieval details. Mode: `input.mode`, else hybrid when semantic search is on
     * for the org (otherwise full-text). Semantic/hybrid fall back to full-text when the model is
     * not available; `fallback` tells why.
     */
    async searchDetailed(input: KnowledgeSearchInput): Promise<SearchResult> {
      const viewer = await resolveViewer(input.viewer, input.orgId, input.actingUserId);
      const vis = visibility(viewer);
      if (!vis) throw forbidden(sm('notMemberOrganization'));
      const limit = clampLimit(input.limit, 20, 100);
      const query = input.query.trim().slice(0, 500);
      const scopes = input.scopes?.length ? input.scopes : null;
      const types = input.types?.length ? input.types : null;
      const filters = (sql: Queryable) => sql`
        d.org_id = ${input.orgId}
        AND ${visibleSql(sql, vis)}
        ${scopes ? sql`AND d.scope_kind = ANY(${scopes}::text[])` : sql``}
        ${input.projectId ? sql`AND (d.scope_kind <> 'project' OR d.project_id = ${input.projectId})` : sql``}
        ${types ? sql`AND d.type = ANY(${types}::text[])` : sql``}`;

      const requested = await requestedMode(input.orgId, input.mode);
      if (!query) {
        const rows = await db<Row[]>`SELECT ${db.unsafe(DOC_COLS)} FROM knowledge_docs d WHERE ${filters(db)} ORDER BY d.updated_at DESC LIMIT ${limit}`;
        return { hits: rows.map((r) => ({ doc: toDoc(r), snippet: excerpt(r.body, 240), rank: 0 })), mode: requested, fallback: null };
      }

      const plan = await retrievalPlan(input.orgId, query, requested);
      const pool = plan.vector ? Math.min(100, Math.max(limit * 2, 30)) : limit;

      const fulltext = async (): Promise<(Row & { rank: number; snippet: string })[]> => {
        const prefix = prefixTsQuery(query) ?? '';
        return db<(Row & { rank: number; snippet: string })[]>`
          WITH q AS (
            SELECT websearch_to_tsquery('hive', ${query}) AS web,
                   to_tsquery('hive', ${prefix}) AS pre,
                   hive_unaccent(${query}) AS raw
          )
          SELECT ${db.unsafe(DOC_COLS)},
            (ts_rank_cd(d.search, q.web) * 2 + ts_rank(d.search, q.pre) + word_similarity(q.raw, hive_unaccent(d.title)))::float8 AS rank,
            ts_headline('hive', d.body, CASE WHEN numnode(q.pre) > 0 THEN q.pre ELSE q.web END, ${HEADLINE_OPTIONS}) AS snippet
          FROM knowledge_docs d, q
          WHERE ${filters(db)}
            AND (d.search @@ q.web OR (numnode(q.pre) > 0 AND d.search @@ q.pre) OR q.raw <% hive_unaccent(d.title))
          ORDER BY rank DESC, d.updated_at DESC
          LIMIT ${pool}`;
      };

      const semanticRows = async (vector: string, floor: number): Promise<(Row & { similarity: number; chunk: string })[]> =>
        db.begin(async (tx) => {
          await tx`SELECT set_config('hnsw.ef_search', '200', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
          return tx<(Row & { similarity: number; chunk: string })[]>`
            WITH c AS MATERIALIZED (
              SELECT ch.doc_id, ch.content, ch.embedding <=> ${vector}::vector AS dist
              FROM knowledge_chunks ch JOIN knowledge_docs d ON d.id = ch.doc_id
              WHERE ch.org_id = ${input.orgId} AND ch.doc_id IS NOT NULL AND ${filters(tx)}
              ORDER BY ch.embedding <=> ${vector}::vector
              LIMIT ${pool * 4}
            ), best AS (
              SELECT DISTINCT ON (c.doc_id) c.doc_id, c.content, c.dist FROM c ORDER BY c.doc_id, c.dist
            )
            SELECT ${tx.unsafe(DOC_COLS)}, (1 - best.dist)::float8 AS similarity, best.content AS chunk
            FROM best JOIN knowledge_docs d ON d.id = best.doc_id
            WHERE 1 - best.dist >= ${floor}
            ORDER BY best.dist, d.updated_at DESC
            LIMIT ${pool}`;
        });

      if (!plan.vector) {
        const rows = await fulltext();
        return {
          hits: rows.map(({ rank, snippet, ...r }) => ({ doc: toDoc(r), snippet: cleanSnippet(snippet), rank: Number(rank), matchedBy: ['fulltext'] })),
          mode: plan.mode,
          fallback: plan.fallback,
        };
      }
      const floor = input.minScore ?? plan.minSimilarity;
      if (plan.mode === 'semantic') {
        const rows = await semanticRows(plan.vector, floor);
        return {
          hits: rows.slice(0, limit).map(({ similarity, chunk, ...r }) => ({
            doc: toDoc(r),
            snippet: excerpt(chunk, 240),
            rank: Number(similarity),
            score: clamp01(Number(similarity)),
            matchedBy: ['semantic'],
          })),
          mode: 'semantic',
          fallback: null,
        };
      }
      const [ft, sem] = await Promise.all([fulltext(), semanticRows(plan.vector, floor)]);
      const byId = new Map<Id, { row: Row; snippet: string | null; chunk: string | null }>();
      for (const { rank: _r, snippet, ...r } of ft) byId.set(r.id, { row: r, snippet: cleanSnippet(snippet), chunk: null });
      for (const { similarity: _s, chunk, ...r } of sem) {
        const e = byId.get(r.id);
        if (e) e.chunk = chunk;
        else byId.set(r.id, { row: r, snippet: null, chunk });
      }
      const fused = fuseRrf([
        { retriever: 'fulltext', ids: ft.map((r) => r.id) },
        { retriever: 'semantic', ids: sem.map((r) => r.id) },
      ]);
      return {
        hits: fused.slice(0, limit).map((f) => {
          const e = byId.get(f.id)!;
          return {
            doc: toDoc(e.row),
            snippet: e.snippet || excerpt(e.chunk ?? e.row.body, 240),
            rank: f.rrf,
            score: f.score,
            matchedBy: f.matchedBy,
          };
        }),
        mode: 'hybrid',
        fallback: null,
      };
    },

    async write(input: KnowledgeWriteInput): Promise<KnowledgeDoc> {
      const title = validateContent(input);
      const tags = normalizeTags(input.tags);
      const scope = input.scope;
      const viewer = await resolveViewer(input.author, scope.orgId, input.actingUserId);
      if (input.author.kind === 'user' && !viewer.role) throw forbidden(sm('notMemberOrganization'));
      await validateScope(scope);
      const cols = scopeColumns(scope);
      const author = input.author;
      const message = input.message?.trim() ?? '';

      const result = await db.begin(async (tx) => {
        if (input.id) {
          const existing = await loadRow(tx, input.id, true);
          if (!existing || !canRead(existing, viewer)) throw notFound(sm('documentDoesNotExist'));
          if (!canEdit(existing, viewer)) {
            throw forbidden(existing.source === 'marketplace' ? sm('marketplaceGuidelinesReadOnly') : sm('noPermissionEditDocument'));
          }
          const target = { orgId: scope.orgId, ...cols };
          if (scope.orgId !== existing.orgId) throw badRequest(sm('documentCannotMovedAnotherOrganization'));
          if (!canWriteScope(target, input.type, viewer)) throw forbidden(sm('noPermissionWriteScope'));
          if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
            throw conflict(sm('documentChangedMeantimeCurrentVersionRefresh', { version: existing.version }));
          }
          const links = await validLinks(tx, scope.orgId, mergeLinks(input.links ?? existing.links, input.body, existing.id));
          const same =
            existing.title === title &&
            existing.body === input.body &&
            existing.type === input.type &&
            existing.scopeKind === cols.scopeKind &&
            existing.projectId === cols.projectId &&
            existing.userId === cols.userId &&
            existing.agentId === cols.agentId &&
            existing.tags.join('\u0000') === tags.join('\u0000') &&
            existing.links.join(',') === links.join(',');
          if (same) return { doc: toDoc(existing), change: null };
          const version = existing.version + 1;
          await tx`
            UPDATE knowledge_docs SET
              scope_kind = ${cols.scopeKind}, project_id = ${cols.projectId}, user_id = ${cols.userId}, agent_id = ${cols.agentId},
              type = ${input.type}, title = ${title}, body = ${input.body}, tags = ${tags}::text[],
              author_kind = ${author.kind}, author_id = ${author.id ?? null}, version = ${version}
            WHERE id = ${existing.id}`;
          await insertVersion(tx, { id: existing.id, version, type: input.type, title, body: input.body, tags }, author, message);
          await replaceLinks(tx, existing.id, links);
          const row = (await loadRow(tx, existing.id))!;
          return { doc: toDoc(row), change: 'updated' as const };
        }

        if (!canWriteScope({ orgId: scope.orgId, ...cols }, input.type, viewer)) {
          throw forbidden(input.type === 'guideline' ? sm('onlyAdminCreatesGuidelines') : sm('noPermissionWriteScope'));
        }
        const [created] = await tx<{ id: Id }[]>`
          INSERT INTO knowledge_docs (org_id, scope_kind, project_id, user_id, agent_id, type, title, body, tags, author_kind, author_id)
          VALUES (${scope.orgId}, ${cols.scopeKind}, ${cols.projectId}, ${cols.userId}, ${cols.agentId}, ${input.type}, ${title},
                  ${input.body}, ${tags}::text[], ${author.kind}, ${author.id ?? null})
          RETURNING id`;
        const id = created!.id;
        await insertVersion(tx, { id, version: 1, type: input.type, title, body: input.body, tags }, author, message || 'Document created');
        await replaceLinks(tx, id, await validLinks(tx, scope.orgId, mergeLinks(input.links, input.body, id)));
        const row = (await loadRow(tx, id))!;
        return { doc: toDoc(row), change: 'created' as const };
      });

      if (result.change) {
        await emitDoc(result.doc, result.change);
        if (result.change === 'created') {
          await ctx.audit({ orgId: scope.orgId, actor: author, action: 'knowledge.doc.created', target: result.doc.id, data: { type: result.doc.type, scope: scope.kind } });
        }
      }
      return result.doc;
    },

    async get(docId: Id): Promise<KnowledgeDoc | null> {
      const row = await loadRow(db, docId);
      return row ? toDoc(row) : null;
    },

    async readDoc(input: { docId: Id; viewer: Actor; actingUserId?: Id }): Promise<KnowledgeDoc | null> {
      const row = await loadRow(db, input.docId);
      if (!row) return null;
      const viewer = await resolveViewer(input.viewer, row.orgId, input.actingUserId);
      return canRead(row, viewer) ? toDoc(row) : null;
    },

    async deleteDoc(input: { docId: Id; actor: Actor; actingUserId?: Id }): Promise<KnowledgeDoc> {
      const row = await loadRow(db, input.docId);
      if (!row) throw notFound(sm('documentDoesNotExist'));
      const viewer = await resolveViewer(input.actor, row.orgId, input.actingUserId);
      if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
      if (!canDelete(row, viewer)) throw forbidden(row.source === 'marketplace' ? sm('uninstallGuidelinesInMarketplace') : sm('noPermissionDeleteDocument'));
      await db`DELETE FROM knowledge_docs WHERE id = ${row.id}`;
      const doc = toDoc(row);
      await emitDoc(doc, 'deleted');
      await ctx.audit({ orgId: row.orgId, actor: input.actor, action: 'knowledge.doc.deleted', target: row.id, data: { title: row.title } });
      return doc;
    },

    // ---- memories --------------------------------------------------------------------------------

    async remember(input: {
      orgId: Id;
      owner: { kind: 'user' | 'agent'; id: Id };
      content: string;
      tags?: string[];
      visibility?: MemoryVisibility;
      projectId?: Id | null;
      sourceRunId?: Id | null;
      pendingFor?: Id;
    }): Promise<MemoryItem> {
      const content = input.content.trim();
      if (!content) throw badRequest(sm('contentRequired'));
      if (content.length > MAX_MEMORY) throw badRequest(sm('entryMostCharacters', { MAX_MEMORY }));
      if (!UUID_RE.test(input.owner.id)) throw badRequest(sm('invalidMemoryOwner'));
      const uuidOrNull = (v: Id | null | undefined): Id | null => (v && UUID_RE.test(v) ? v : null);
      const pendingFor = input.owner.kind === 'agent' ? uuidOrNull(input.pendingFor) : null;
      const tags = normalizeTags(input.tags);
      // PLQ-414: a new agent memory is shared with the team; a person's memory stays theirs.
      // PLQ-610: an agent memory from a private conversation waits for the person who asked.
      const visibility: MemoryVisibility = pendingFor ? 'pending' : input.owner.kind === 'agent' ? (input.visibility === 'pending' ? 'owner' : (input.visibility ?? 'team')) : 'owner';
      const [row] = await db<MemoryRow[]>`
        INSERT INTO knowledge_memories (org_id, owner_kind, owner_id, content, tags, visibility, project_id, source_run_id, pending_user_id)
        VALUES (${input.orgId}, ${input.owner.kind}, ${input.owner.id}, ${content}, ${tags}::text[], ${visibility},
          ${uuidOrNull(input.projectId)}, ${uuidOrNull(input.sourceRunId)}, ${pendingFor})
        RETURNING ${db.unsafe(MEMORY_COLS)}`;
      const memory = toMemory(row!);
      await ctx.bus.emit('knowledge.memory.changed', { memory, change: 'created' }, { audience: await memoryAudienceOf(memory) });
      return memory;
    },

    async recall(input: {
      orgId: Id;
      owner: { kind: 'user' | 'agent'; id: Id };
      query?: string;
      limit?: number;
      mode?: SearchMode;
      sharedOnly?: boolean;
      projectId?: Id;
      pendingFor?: Id;
    }): Promise<MemoryItem[]> {
      return (await service.recallDetailed(input)).memories;
    },

    /** recall with retrieval details (hybrid by default when semantic search is on for the org) */
    async recallDetailed(input: {
      orgId: Id;
      owner: { kind: 'user' | 'agent'; id: Id };
      query?: string;
      limit?: number;
      mode?: SearchMode;
      minScore?: number;
      /** PLQ-414: only memories shared with the team (`visibility = 'team'`) */
      sharedOnly?: boolean;
      /** PLQ-610: rank this project's memories first (no filter) */
      projectId?: Id;
      /** PLQ-610: also the `pending` memories this person decides (nobody else ever gets them) */
      pendingFor?: Id;
    }): Promise<RecallResult> {
      const pendingFor = input.pendingFor && UUID_RE.test(input.pendingFor) ? input.pendingFor : null;
      const projectId = input.projectId && UUID_RE.test(input.projectId) ? input.projectId : undefined;
      // PLQ-610: a pending memory only for the person who decides it
      const shared = input.sharedOnly
        ? db`AND (m.visibility = 'team' OR (m.visibility = 'pending' AND m.pending_user_id = ${pendingFor}))`
        : db`AND (m.visibility <> 'pending' OR m.pending_user_id = ${pendingFor})`;
      // current project first, then no project, then other projects (PLQ-610)
      const projectTier = projectId ? db`CASE WHEN m.project_id = ${projectId} THEN 0 WHEN m.project_id IS NULL THEN 1 ELSE 2 END,` : db``;
      const requested = await requestedMode(input.orgId, input.mode);
      if (!UUID_RE.test(input.owner.id)) return { memories: [], mode: requested, fallback: null };
      const limit = clampLimit(input.limit, 20, 200);
      const query = input.query?.trim().slice(0, 500) ?? '';
      if (!query) {
        const rows = await db<MemoryRow[]>`
          SELECT ${db.unsafe(MEMORY_COLS)} FROM knowledge_memories m
          WHERE org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id} ${shared}
          ORDER BY ${projectTier} created_at DESC LIMIT ${limit}`;
        return { memories: rows.map(toMemory), mode: requested, fallback: null };
      }
      const plan = await retrievalPlan(input.orgId, query, requested);
      const pool = plan.vector ? Math.min(200, Math.max(limit * 2, 30)) : limit;
      const fulltext = () => {
        const prefix = prefixTsQuery(query) ?? '';
        return db<MemoryRow[]>`
          WITH q AS (SELECT websearch_to_tsquery('hive', ${query}) AS web, to_tsquery('hive', ${prefix}) AS pre)
          SELECT ${db.unsafe(MEMORY_COLS)} FROM knowledge_memories m, q
          WHERE m.org_id = ${input.orgId} AND m.owner_kind = ${input.owner.kind} AND m.owner_id = ${input.owner.id} ${shared}
            AND (m.search @@ q.web OR (numnode(q.pre) > 0 AND m.search @@ q.pre))
          ORDER BY ${projectTier} ts_rank_cd(m.search, q.web) * 2 + ts_rank(m.search, q.pre) DESC, m.created_at DESC
          LIMIT ${pool}`;
      };
      if (!plan.vector) return { memories: (await fulltext()).map(toMemory), mode: plan.mode, fallback: plan.fallback };
      const vector = plan.vector;
      const floor = input.minScore ?? plan.minSimilarity;
      const semanticRows = () =>
        db.begin(async (tx) => {
          await tx`SELECT set_config('hnsw.ef_search', '200', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
          return tx<MemoryRow[]>`
            WITH c AS MATERIALIZED (
              SELECT ch.memory_id, ch.embedding <=> ${vector}::vector AS dist
              FROM knowledge_chunks ch JOIN knowledge_memories m ON m.id = ch.memory_id
              WHERE ch.org_id = ${input.orgId} AND ch.memory_id IS NOT NULL
                AND m.org_id = ${input.orgId} AND m.owner_kind = ${input.owner.kind} AND m.owner_id = ${input.owner.id}
                ${
                  input.sharedOnly
                    ? tx`AND (m.visibility = 'team' OR (m.visibility = 'pending' AND m.pending_user_id = ${pendingFor}))`
                    : tx`AND (m.visibility <> 'pending' OR m.pending_user_id = ${pendingFor})`
                }
              ORDER BY ch.embedding <=> ${vector}::vector
              LIMIT ${pool * 2}
            ), best AS (
              SELECT c.memory_id, min(c.dist) AS dist FROM c GROUP BY c.memory_id
            )
            SELECT ${tx.unsafe(
              MEMORY_COLS.split(', ')
                .map((c) => `m.${c}`)
                .join(', '),
            )}
            FROM best JOIN knowledge_memories m ON m.id = best.memory_id
            WHERE 1 - best.dist >= ${floor}
            ORDER BY best.dist, m.created_at DESC
            LIMIT ${pool}`;
        });
      if (plan.mode === 'semantic') return { memories: rankByProject((await semanticRows()).map(toMemory), projectId).slice(0, limit), mode: 'semantic', fallback: null };
      const [ft, sem] = await Promise.all([fulltext(), semanticRows()]);
      const byId = new Map<Id, MemoryRow>();
      for (const r of [...ft, ...sem]) if (!byId.has(r.id)) byId.set(r.id, r);
      const fused = fuseRrf([
        { retriever: 'fulltext', ids: ft.map((r) => r.id) },
        { retriever: 'semantic', ids: sem.map((r) => r.id) },
      ]);
      const ranked = rankByProject(
        fused.map((f) => toMemory(byId.get(f.id)!)),
        projectId,
      );
      return { memories: ranked.slice(0, limit), mode: 'hybrid', fallback: null };
    },

    async forget(input: { orgId: Id; owner: { kind: 'user' | 'agent'; id: Id }; memoryId: Id; sharedOnly?: boolean }): Promise<boolean> {
      if (!UUID_RE.test(input.memoryId)) return false;
      const [row] = await db<MemoryRow[]>`
        DELETE FROM knowledge_memories
        WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id}
          AND visibility <> 'pending' ${input.sharedOnly ? db`AND visibility = 'team'` : db``}
        RETURNING ${db.unsafe(MEMORY_COLS)}`;
      if (!row) return false;
      const memory = toMemory(row);
      await ctx.bus.emit('knowledge.memory.changed', { memory, change: 'deleted' }, { audience: await memoryAudienceOf(memory) });
      return true;
    },

    async updateMemory(input: {
      orgId: Id;
      owner: { kind: 'user' | 'agent'; id: Id };
      memoryId: Id;
      content?: string;
      tags?: string[];
      /** PLQ-414: share an owner-only agent memory with the team (the agent's owner only, checked by the route) */
      visibility?: MemoryVisibility;
      /** the caller may touch only shared memories */
      sharedOnly?: boolean;
    }): Promise<MemoryItem | null> {
      if (!UUID_RE.test(input.memoryId)) return null;
      const content = input.content?.trim();
      if (content !== undefined && !content) throw badRequest(sm('contentRequired'));
      if (content && content.length > MAX_MEMORY) throw badRequest(sm('entryMostCharacters', { MAX_MEMORY }));
      const tags = input.tags ? normalizeTags(input.tags) : null;
      const [row] = await db<MemoryRow[]>`
        UPDATE knowledge_memories SET
          content = coalesce(${content ?? null}, content),
          tags = coalesce(${tags ? tags : null}::text[], tags),
          visibility = CASE WHEN owner_kind = 'agent' THEN coalesce(${input.visibility ?? null}, visibility) ELSE visibility END
        WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND owner_kind = ${input.owner.kind} AND owner_id = ${input.owner.id}
          AND visibility <> 'pending' ${input.sharedOnly ? db`AND visibility = 'team'` : db``}
        RETURNING ${db.unsafe(MEMORY_COLS)}`;
      if (!row) return null;
      const memory = toMemory(row);
      await ctx.bus.emit('knowledge.memory.changed', { memory, change: 'updated' }, { audience: await memoryAudienceOf(memory) });
      return memory;
    },

    /**
     * PLQ-610 (D66): the person decides a memory an agent kept from their private conversation:
     * `team` shares it with everyone who calls the agent, `personal` moves it into that person's
     * own memory (the agent uses it only in their runs), `discard` deletes it. Only the person it
     * waits for may decide (null for anyone else and for an unknown id).
     */
    async resolvePendingMemory(input: { orgId: Id; userId: Id; memoryId: Id; choice: PendingMemoryChoice }): Promise<{ memory: MemoryItem; previous: MemoryItem } | null> {
      if (!UUID_RE.test(input.memoryId) || !UUID_RE.test(input.userId)) return null;
      const result = await db.begin(async (tx) => {
        const [before] = await tx<MemoryRow[]>`
          SELECT ${tx.unsafe(MEMORY_COLS)} FROM knowledge_memories
          WHERE id = ${input.memoryId} AND org_id = ${input.orgId} AND visibility = 'pending' AND pending_user_id = ${input.userId}
          FOR UPDATE`;
        if (!before) return null;
        const previous = toMemory(before);
        const [row] =
          input.choice === 'discard'
            ? await tx<MemoryRow[]>`DELETE FROM knowledge_memories WHERE id = ${input.memoryId} RETURNING ${tx.unsafe(MEMORY_COLS)}`
            : input.choice === 'team'
              ? await tx<MemoryRow[]>`
                  UPDATE knowledge_memories SET visibility = 'team', pending_user_id = NULL
                  WHERE id = ${input.memoryId} RETURNING ${tx.unsafe(MEMORY_COLS)}`
              : await tx<MemoryRow[]>`
                  UPDATE knowledge_memories SET owner_kind = 'user', owner_id = ${input.userId}, visibility = 'owner', pending_user_id = NULL
                  WHERE id = ${input.memoryId} RETURNING ${tx.unsafe(MEMORY_COLS)}`;
        return row ? { memory: toMemory(row), previous } : null;
      });
      if (!result) return null;
      // the pending memory leaves its only viewer's list; a shared or moved one appears where it now lives
      await ctx.bus.emit('knowledge.memory.changed', { memory: result.previous, change: 'deleted' }, { audience: { users: [input.userId] } });
      if (input.choice !== 'discard') await ctx.bus.emit('knowledge.memory.changed', { memory: result.memory, change: 'created' }, { audience: await memoryAudienceOf(result.memory) });
      await ctx.audit({
        orgId: input.orgId,
        actor: { kind: 'user', id: input.userId },
        action: 'knowledge.memory.pending_resolved',
        target: input.memoryId,
        data: { choice: input.choice, agentId: result.previous.owner.id },
      });
      return result;
    },

    canAccessMemories,

    // ---- guidelines ------------------------------------------------------------------------------

    async guidelinesFor(projectId: Id | null, orgId: Id): Promise<{ docs: KnowledgeDoc[]; text: string }> {
      await syncGuidelines(orgId);
      const project = projectId ? await ctx.identity.getProject(projectId) : null;
      if (projectId && (!project || project.orgId !== orgId)) throw badRequest(sm('projectDoesNotExistOrganization'));
      const disabled = projectId ? await disabledGuidelines(projectId) : [];
      const orgRows = await db<Row[]>`
        SELECT ${db.unsafe(DOC_COLS)} FROM knowledge_docs d
        WHERE d.org_id = ${orgId} AND d.scope_kind = 'org' AND d.type = 'guideline'
          AND NOT (d.id = ANY(${disabled}::uuid[]))
        ORDER BY (d.source = 'marketplace') DESC, lower(d.title)`;
      const projectRows = projectId
        ? await db<Row[]>`
            SELECT ${db.unsafe(DOC_COLS)} FROM knowledge_docs d
            WHERE d.org_id = ${orgId} AND d.scope_kind = 'project' AND d.project_id = ${projectId} AND d.type = 'guideline'
            ORDER BY lower(d.title)`
        : [];
      const docs = [...orgRows, ...projectRows].map(toDoc);
      const text = renderGuidelines({
        org: orgRows.map((r) => ({ title: r.title, body: r.body })),
        project: projectRows.map((r) => ({ title: r.title, body: r.body })),
        projectName: project?.name ?? null,
      });
      return { docs, text };
    },

    async rulesOverview(projectId: Id, viewer: Viewer): Promise<RulesOverview> {
      const project = await ctx.identity.getProject(projectId);
      if (!project || project.orgId !== viewer.orgId) throw notFound(sm('projectDoesNotExist'));
      await syncGuidelines(viewer.orgId);
      const disabled = new Set(await disabledGuidelines(projectId));
      const orgRows = await db<Row[]>`
        SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
        WHERE d.org_id = ${viewer.orgId} AND d.scope_kind = 'org' AND d.type = 'guideline'
        ORDER BY (d.source = 'marketplace') DESC, lower(d.title)`;
      const projectRows = await db<Row[]>`
        SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
        WHERE d.org_id = ${viewer.orgId} AND d.scope_kind = 'project' AND d.project_id = ${projectId} AND d.type = 'guideline'
        ORDER BY lower(d.title)`;
      const [orgSummaries, projectSummaries, merged] = await Promise.all([summarize(orgRows), summarize(projectRows), service.guidelinesFor(projectId, viewer.orgId)]);
      return {
        projectId,
        orgGuidelines: orgSummaries.map((s) => ({ ...s, enabled: !disabled.has(s.id) })),
        projectRules: projectSummaries,
        text: merged.text,
        canManage: canWriteScope({ orgId: viewer.orgId, scopeKind: 'project', userId: null, agentId: null }, 'guideline', viewer),
      };
    },

    async setDisabledGuidelines(projectId: Id, ids: Id[], viewer: Viewer): Promise<Id[]> {
      const project = await ctx.identity.getProject(projectId);
      if (!project || project.orgId !== viewer.orgId) throw notFound(sm('projectDoesNotExist'));
      if (!canWriteScope({ orgId: viewer.orgId, scopeKind: 'project', userId: null, agentId: null }, 'guideline', viewer)) {
        throw forbidden(sm('onlyAdminChangeProjectGuidelines'));
      }
      const valid = ids.length
        ? (
            await db<{ id: Id }[]>`
              SELECT id FROM knowledge_docs WHERE org_id = ${viewer.orgId} AND scope_kind = 'org' AND type = 'guideline'
                AND id = ANY(${ids.filter((i) => UUID_RE.test(i))}::uuid[])`
          ).map((r) => r.id)
        : [];
      await db`
        INSERT INTO knowledge_project_settings (project_id, org_id, disabled_guideline_ids)
        VALUES (${projectId}, ${viewer.orgId}, ${valid}::uuid[])
        ON CONFLICT (project_id) DO UPDATE SET disabled_guideline_ids = EXCLUDED.disabled_guideline_ids, updated_at = now()`;
      await ctx.bus.emit('knowledge.rules.changed', { orgId: viewer.orgId, projectId }, { audience: { org: viewer.orgId } });
      return valid;
    },

    // ---- listing / detail / history -----------------------------------------------------------

    async listDocs(input: ListDocsInput): Promise<DocSummary[]> {
      const viewer = await resolveViewer(input.viewer, input.orgId, input.actingUserId);
      const vis = visibility(viewer);
      if (!vis) throw forbidden(sm('notMemberOrganization'));
      const limit = clampLimit(input.limit, 500, 1000);
      const owner = input.ownerId && UUID_RE.test(input.ownerId) ? input.ownerId : null;
      const rows = await db<Row[]>`
        SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
        WHERE d.org_id = ${input.orgId} AND ${visibleSql(db, vis)}
          ${input.scope ? db`AND d.scope_kind = ${input.scope}` : db``}
          ${input.projectId ? db`AND d.project_id = ${input.projectId}` : db``}
          ${owner ? db`AND (d.user_id = ${owner} OR d.agent_id = ${owner})` : db``}
          ${input.type ? db`AND d.type = ${input.type}` : db``}
          ${input.tag ? db`AND ${input.tag} = ANY(d.tags)` : db``}
        ORDER BY d.updated_at DESC
        LIMIT ${limit}`;
      return summarize(rows);
    },

    async docDetail(docId: Id, actor: Actor): Promise<DocDetail> {
      const row = await loadRow(db, docId);
      if (!row) throw notFound(sm('documentDoesNotExist'));
      const viewer = await resolveViewer(actor, row.orgId);
      if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
      const vis = visibility(viewer)!;
      const linkRows = row.links.length
        ? await db<Row[]>`SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
            WHERE d.id = ANY(${row.links}::uuid[]) AND ${visibleSql(db, vis)}`
        : [];
      const order = new Map(row.links.map((id, i) => [id, i]));
      linkRows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      const backRows = await db<Row[]>`
        SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d JOIN knowledge_links l ON l.from_doc_id = d.id
        WHERE l.to_doc_id = ${row.id} AND ${visibleSql(db, vis)} ORDER BY d.updated_at DESC LIMIT 200`;
      const doc = toDoc(row);
      const [links, backlinks, names] = await Promise.all([summarize(linkRows), summarize(backRows), authorNames([doc.author])]);
      return {
        doc,
        source: row.source,
        sourceSlug: row.sourceSlug,
        sourceVersion: row.sourceVersion,
        authorName: nameOf(names, doc.author),
        canEdit: canEdit(row, viewer),
        canDelete: canDelete(row, viewer),
        links,
        backlinks,
      };
    },

    async versions(docId: Id, actor: Actor): Promise<DocVersion[]> {
      const row = await loadRow(db, docId);
      if (!row) throw notFound(sm('documentDoesNotExist'));
      const viewer = await resolveViewer(actor, row.orgId);
      if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
      const rows = await db<(Omit<DocVersion, 'author' | 'authorName'> & { authorKind: Actor['kind']; authorId: Id | null })[]>`
        SELECT doc_id, version, type, title, body, tags, author_kind, author_id, message, created_at
        FROM knowledge_doc_versions WHERE doc_id = ${row.id} ORDER BY version DESC`;
      const actors = rows.map((r) => toActor(r.authorKind, r.authorId));
      const names = await authorNames(actors);
      return rows.map(({ authorKind: _k, authorId: _i, ...r }, i) => ({ ...r, author: actors[i]!, authorName: nameOf(names, actors[i]!) }));
    },

    async restoreVersion(docId: Id, version: number, actor: Actor): Promise<KnowledgeDoc> {
      const row = await loadRow(db, docId);
      if (!row) throw notFound(sm('documentDoesNotExist'));
      const viewer = await resolveViewer(actor, row.orgId);
      if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
      const [v] = await db<{ type: KnowledgeDocType; title: string; body: string; tags: string[] }[]>`
        SELECT type, title, body, tags FROM knowledge_doc_versions WHERE doc_id = ${row.id} AND version = ${version}`;
      if (!v) throw notFound(sm('theVersionDoesNotExist'));
      return service.write({
        id: row.id,
        scope: toScope(row),
        type: v.type,
        title: v.title,
        body: v.body,
        tags: v.tags,
        links: row.links,
        author: actor,
        expectedVersion: row.version,
        message: `Restored version ${version}`,
      });
    },

    async tags(orgId: Id, actor: Actor): Promise<{ tag: string; count: number }[]> {
      const vis = visibility(await resolveViewer(actor, orgId));
      if (!vis) throw forbidden(sm('notMemberOrganization'));
      return db<{ tag: string; count: number }[]>`
        SELECT t.tag, count(*)::int AS count
        FROM knowledge_docs d CROSS JOIN LATERAL unnest(d.tags) AS t(tag)
        WHERE d.org_id = ${orgId} AND ${visibleSql(db, vis)}
        GROUP BY t.tag ORDER BY count DESC, t.tag LIMIT 200`;
    },

    /** counts per scope / project / type for the tree */
    async treeCounts(orgId: Id, actor: Actor): Promise<{ scope: ScopeKind; projectId: Id | null; ownerId: Id | null; type: KnowledgeDocType; count: number }[]> {
      const vis = visibility(await resolveViewer(actor, orgId));
      if (!vis) throw forbidden(sm('notMemberOrganization'));
      return db`
        SELECT d.scope_kind AS scope, d.project_id, coalesce(d.user_id, d.agent_id) AS owner_id, d.type, count(*)::int AS count
        FROM knowledge_docs d
        WHERE d.org_id = ${orgId} AND ${visibleSql(db, vis)}
        GROUP BY 1, 2, 3, 4`;
    },

    /** Code index (Knowledge → Code): repositories connected to projects */
    code,
    searchCode: code.search,
    readCode: code.read,
  };

  return service satisfies KnowledgeServiceImpl;
}
