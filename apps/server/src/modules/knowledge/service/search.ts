import type { Id, KnowledgeSearchHit, KnowledgeSearchInput, SearchMode } from '@hive/contracts';
import type { Db, Queryable } from '../../../sdk.ts';
import { forbidden, sm } from '../../../sdk.ts';
import { visibility } from '../access.ts';
import { toDoc, type Row } from '../mapping.ts';
import type { SemanticUnavailable } from '../semantic/index.ts';
import { fuseRrf } from '../semantic/rrf.ts';
import { HEADLINE_OPTIONS, cleanSnippet, excerpt, prefixTsQuery } from '../text.ts';
import { DOC_COLS, clamp01, clampLimit, visibleSql, type KnowledgeDeps } from './deps.ts';

export interface SearchResult {
  hits: KnowledgeSearchHit[];
  mode: SearchMode;
  fallback: SemanticUnavailable | null;
}

type Filters = (sql: Queryable) => ReturnType<typeof visibleSql>;

function fulltextDocs(db: Db, filters: Filters, query: string, pool: number): Promise<(Row & { rank: number; snippet: string })[]> {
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
}

function semanticDocs(db: Db, filters: Filters, orgId: Id, vector: string, floor: number, pool: number): Promise<(Row & { similarity: number; chunk: string })[]> {
  return db.begin(async (tx) => {
    await tx`SELECT set_config('hnsw.ef_search', '200', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
    return tx<(Row & { similarity: number; chunk: string })[]>`
      WITH c AS MATERIALIZED (
        SELECT ch.doc_id, ch.content, ch.embedding <=> ${vector}::vector AS dist
        FROM knowledge_chunks ch JOIN knowledge_docs d ON d.id = ch.doc_id
        WHERE ch.org_id = ${orgId} AND ch.doc_id IS NOT NULL AND ${filters(tx)}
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
}

function fuseDocHits(ft: (Row & { rank: number; snippet: string })[], sem: (Row & { similarity: number; chunk: string })[], limit: number): KnowledgeSearchHit[] {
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
  return fused.slice(0, limit).map((f) => {
    const e = byId.get(f.id)!;
    return {
      doc: toDoc(e.row),
      snippet: e.snippet || excerpt(e.chunk ?? e.row.body, 240),
      rank: f.rrf,
      score: f.score,
      matchedBy: f.matchedBy,
    };
  });
}

export function createDocSearch(deps: Pick<KnowledgeDeps, 'db' | 'resolveViewer' | 'requestedMode' | 'retrievalPlan'>) {
  const { db, resolveViewer, requestedMode, retrievalPlan } = deps;

  async function searchDetailed(input: KnowledgeSearchInput): Promise<SearchResult> {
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

    if (!plan.vector) {
      const rows = await fulltextDocs(db, filters, query, pool);
      return {
        hits: rows.map(({ rank, snippet, ...r }) => ({ doc: toDoc(r), snippet: cleanSnippet(snippet), rank: Number(rank), matchedBy: ['fulltext'] })),
        mode: plan.mode,
        fallback: plan.fallback,
      };
    }
    const floor = input.minScore ?? plan.minSimilarity;
    if (plan.mode === 'semantic') {
      const rows = await semanticDocs(db, filters, input.orgId, plan.vector, floor, pool);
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
    const [ft, sem] = await Promise.all([fulltextDocs(db, filters, query, pool), semanticDocs(db, filters, input.orgId, plan.vector, floor, pool)]);
    return { hits: fuseDocHits(ft, sem, limit), mode: 'hybrid', fallback: null };
  }

  return {
    searchDetailed,
    async search(input: KnowledgeSearchInput): Promise<KnowledgeSearchHit[]> {
      return (await searchDetailed(input)).hits;
    },
  };
}
