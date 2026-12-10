import type { Actor, Audience, Id, KnowledgeDoc, KnowledgeScope, SearchMode } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { projectArchived } from '../../../sdk.ts';
import type { Viewer, Visibility } from '../access.ts';
import { toDoc, type Row } from '../mapping.ts';
import type { SemanticIndex, SemanticUnavailable } from '../semantic/index.ts';
import { excerpt } from '../text.ts';
import type { DocSummary, ScopeKind } from '../types.ts';

export const DOC_COLS = `d.id, d.org_id, d.scope_kind, d.project_id, d.user_id, d.agent_id, d.type, d.title, d.body, d.tags,
  d.author_kind, d.author_id, d.version, d.source, d.source_slug, d.source_version, d.created_at, d.updated_at,
  coalesce(ARRAY(SELECT l.to_doc_id FROM knowledge_links l WHERE l.from_doc_id = d.id ORDER BY l.created_at, l.to_doc_id), '{}') AS links`;
export const SUMMARY_COLS = DOC_COLS.replace('d.body,', 'left(d.body, 800) AS body,');

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RetrievalPlan {
  mode: SearchMode;
  vector: string | null;
  minSimilarity: number;
  fallback: SemanticUnavailable | null;
}

export const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

export function clampLimit(limit: number | undefined, def: number, max: number): number {
  if (!limit || !Number.isFinite(limit)) return def;
  return Math.max(1, Math.min(max, Math.floor(limit)));
}

export function scopeColumns(scope: KnowledgeScope): { scopeKind: ScopeKind; projectId: Id | null; userId: Id | null; agentId: Id | null } {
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

export function visibleSql(sql: Queryable, vis: Visibility) {
  if (vis.all) return sql`TRUE`;
  const agents = vis.agentIds === 'all' ? sql`TRUE` : sql`d.agent_id = ANY(${vis.agentIds}::uuid[])`;
  return sql`(d.scope_kind IN ('org', 'project')
    OR (d.scope_kind = 'user' AND d.user_id = ANY(${vis.userIds}::uuid[]))
    OR (d.scope_kind = 'agent' AND ${agents}))`;
}

export async function loadDocRow(sql: Queryable, docId: Id, lock = false): Promise<Row | null> {
  if (!UUID_RE.test(docId)) return null;
  const rows = await sql.unsafe<Row[]>(`SELECT ${DOC_COLS} FROM knowledge_docs d WHERE d.id = $1 ${lock ? 'FOR UPDATE OF d' : ''}`, [docId]);
  return rows[0] ?? null;
}

export function nameOf(names: Map<string, string>, a: Actor): string {
  if (a.kind === 'system') return 'Hive5';
  return names.get(`${a.kind}:${a.id}`) ?? (a.kind === 'agent' ? 'Agent' : 'Unknown user');
}

export type KnowledgeDeps = ReturnType<typeof createKnowledgeDeps>;

export function createKnowledgeDeps(ctx: ModuleContext, semantic: SemanticIndex | null) {
  const { db } = ctx;

  async function resolveViewer(actor: Actor, orgId: Id, actingUserId?: Id): Promise<Viewer> {
    const role = actor.kind === 'user' ? await ctx.auth.getOrgRole(actor.id, orgId) : null;
    let acting: Id | undefined;
    if (actor.kind === 'agent' && actingUserId && (await ctx.auth.getOrgRole(actingUserId, orgId))) acting = actingUserId;
    return { actor, orgId, role, actingUserId: acting };
  }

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

  async function summarize(rows: Row[]): Promise<DocSummary[]> {
    const docs = rows.map(toDoc);
    const names = await authorNames(docs.map((d) => d.author));
    return docs.map((d, i) => {
      const { body, ...rest } = d;
      return { ...rest, excerpt: excerpt(body), source: rows[i]!.source, authorName: nameOf(names, d.author) };
    });
  }

  async function assertDocWritable(row: { projectId: Id | null }): Promise<void> {
    if (row.projectId && (await ctx.identity.getProject(row.projectId))?.archivedAt) throw projectArchived();
  }

  async function emitDoc(doc: KnowledgeDoc, change: 'created' | 'updated' | 'deleted') {
    await ctx.bus.emit('knowledge.doc.changed', { doc, change }, { audience: docAudience(doc) });
    if (doc.type === 'guideline') {
      await ctx.bus.emit('knowledge.rules.changed', { orgId: doc.scope.orgId, projectId: doc.scope.kind === 'project' ? doc.scope.projectId : null }, { audience: { org: doc.scope.orgId } });
    }
  }

  async function requestedMode(orgId: Id, mode: SearchMode | undefined): Promise<SearchMode> {
    if (mode) return mode;
    return semantic && (await semantic.isEnabled(orgId)) ? 'hybrid' : 'fulltext';
  }

  async function retrievalPlan(orgId: Id, query: string, mode: SearchMode): Promise<RetrievalPlan> {
    if (mode === 'fulltext') return { mode, vector: null, minSimilarity: 1, fallback: null };
    if (!semantic) return { mode: 'fulltext', vector: null, minSimilarity: 1, fallback: 'server-disabled' };
    const q = await semantic.queryVector(orgId, query);
    if (!q.ok) return { mode: 'fulltext', vector: null, minSimilarity: 1, fallback: q.reason };
    return { mode, vector: q.vector, minSimilarity: q.minSimilarity, fallback: null };
  }

  return { ctx, db, semantic, resolveViewer, authorNames, summarize, assertDocWritable, emitDoc, requestedMode, retrievalPlan };
}
