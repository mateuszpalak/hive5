import type { CodeFileContent, CodeReadInput, CodeSearchHit, CodeSearchInput, CodeSearchResult, Id, SearchMode } from '@hive/contracts';
import type { Db, Queryable } from '../../../sdk.ts';
import { badRequest, forbidden, sm } from '../../../sdk.ts';
import { canRead } from '../access.ts';
import { fuseRrf } from '../semantic/rrf.ts';
import { prefixTsQuery } from '../text.ts';
import { resolve, type CodeDeps, type ResolveViewer } from './deps.ts';
import type { CodeRepos } from './repos.ts';

interface ChunkRow {
  id: string;
  projectId: Id;
  projectName: string;
  repoId: Id;
  repoName: string;
  repoSlug: string;
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  content: string;
  commit: string | null;
  source: string;
}

type Fragment = ReturnType<Db['unsafe']>;
type Filters = (sql: Queryable) => Fragment;

const MAX_READ_LINES = 400;

export function githubUrl(source: string, commit: string | null, path: string, start?: number, end?: number): string | null {
  const m = /^github:([\w.-]+\/[\w.-]+)/.exec(source);
  if (!m || !commit) return null;
  const lines = start ? `#L${start}${end && end !== start ? `-L${end}` : ''}` : '';
  return `https://github.com/${m[1]}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}${lines}`;
}

export function codeSnippet(content: string, startLine: number, query: string, maxLines = 12): { text: string; startLine: number } {
  const lines = content.split('\n');
  if (lines.length <= maxLines) return { text: content, startLine };
  const terms = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_$]+/u)
    .filter((t) => t.length > 1);
  let hit = terms.length ? lines.findIndex((l) => terms.some((t) => l.toLowerCase().includes(t))) : -1;
  if (hit < 0) hit = 0;
  const from = Math.max(0, Math.min(hit - 2, lines.length - maxLines));
  return { text: lines.slice(from, from + maxLines).join('\n'), startLine: startLine + from };
}

const chunkCols = (sql: Queryable) =>
  sql`c.id::text AS id, c.project_id, p.name AS project_name, c.repo_id, pr.name AS repo_name, pr.slug AS repo_slug, c.path, c.language, c.start_line, c.end_line, c.symbol, c.content, r.indexed_commit AS commit, r.source`;

function fulltextChunks(db: Db, filters: Filters, query: string, pool: number): Promise<(ChunkRow & { rank: number })[]> {
  const declBoost = /^[A-Za-z_$][\w$]{1,100}$/.test(query)
    ? db`CASE WHEN c.content ~ ${String.raw`\m(function|def|fn|class|func|const|let|var|val|interface|type|struct|enum|trait|impl|module)\s+` + query.replace(/\$/g, String.raw`\$`) + String.raw`\M`} THEN 1 ELSE 0 END`
    : db`0`;
  const words = query.replace(/[/.:]+/g, ' ');
  return db<(ChunkRow & { rank: number })[]>`
    WITH q AS (SELECT websearch_to_tsquery('simple', knowledge_code_words(${words})) AS web, to_tsquery('simple', ${prefixTsQuery(words) ?? ''}) AS pre)
    SELECT ${chunkCols(db)}, (ts_rank_cd(c.search, q.web) * 2 + ts_rank(c.search, q.pre) + ${declBoost})::float8 AS rank
    FROM knowledge_code_chunks c JOIN knowledge_code_repos r ON r.repo_id = c.repo_id JOIN project_repos pr ON pr.id = c.repo_id JOIN projects p ON p.id = c.project_id, q
    WHERE ${filters(db)} AND (c.search @@ q.web OR (numnode(q.pre) > 0 AND c.search @@ q.pre))
    ORDER BY rank DESC, c.path, c.start_line
    LIMIT ${pool}`;
}

function semanticChunks(db: Db, filters: Filters, vec: string, floor: number, pool: number): Promise<(ChunkRow & { similarity: number })[]> {
  return db.begin(async (tx) => {
    await tx`SELECT set_config('hnsw.ef_search', '200', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
    return tx<(ChunkRow & { similarity: number })[]>`
      SELECT * FROM (
        SELECT ${chunkCols(tx)}, (1 - (c.embedding <=> ${vec}::vector))::float8 AS similarity
        FROM knowledge_code_chunks c JOIN knowledge_code_repos r ON r.repo_id = c.repo_id JOIN project_repos pr ON pr.id = c.repo_id JOIN projects p ON p.id = c.project_id
        WHERE ${filters(tx)} AND c.embedding IS NOT NULL
        ORDER BY c.embedding <=> ${vec}::vector
        LIMIT ${pool}
      ) s WHERE s.similarity >= ${floor}`;
  });
}

function toHit(r: ChunkRow, query: string, extra: Pick<CodeSearchHit, 'rank'> & Partial<CodeSearchHit>): CodeSearchHit {
  const snip = codeSnippet(r.content, r.startLine, query);
  return {
    id: r.id,
    projectId: r.projectId,
    projectName: r.projectName,
    repoId: r.repoId,
    repoName: r.repoName,
    repoSlug: r.repoSlug,
    path: r.path,
    language: r.language,
    startLine: r.startLine,
    endLine: r.endLine,
    symbol: r.symbol,
    snippet: snip.text,
    snippetStartLine: snip.startLine,
    commit: r.commit,
    url: githubUrl(r.source, r.commit, r.path, r.startLine, r.endLine),
    ...extra,
  };
}

function perFile<T extends { path: string; repoId: Id }>(rows: T[]): T[] {
  const seen = new Map<string, number>();
  return rows.filter((r) => {
    const k = `${r.repoId}:${r.path}`;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return n <= 2;
  });
}

export function createCodeSearch(deps: CodeDeps, repos: CodeRepos, resolveViewer: ResolveViewer) {
  const { ctx, db, config, mirror, semantic } = deps;

  async function assertAccess(actor: CodeSearchInput['viewer'], orgId: Id, actingUserId?: Id): Promise<void> {
    const viewer = await resolveViewer(actor, orgId, actingUserId);
    if (!canRead({ orgId, scopeKind: 'project', userId: null, agentId: null }, viewer)) throw forbidden(sm('notMemberOrganization'));
  }

  async function search(input: CodeSearchInput): Promise<CodeSearchResult> {
    await assertAccess(input.viewer, input.orgId, input.actingUserId);
    const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)));
    const query = input.query.trim().slice(0, 300);
    const requested: SearchMode = input.mode ?? (semantic && (await semantic.isEnabled(input.orgId)) ? 'hybrid' : 'fulltext');
    if (!query || !config.enabled) return { hits: [], mode: requested, fallback: null };

    let vector: string | null = null;
    let floor = 1;
    let fallback: CodeSearchResult['fallback'] = null;
    if (requested !== 'fulltext') {
      if (!semantic) fallback = 'server-disabled';
      else {
        const q = await semantic.queryVector(input.orgId, query);
        if (q.ok) {
          vector = q.vector;
          floor = q.minSimilarity;
        } else fallback = q.reason;
      }
    }
    const mode: SearchMode = vector ? requested : 'fulltext';
    const pool = vector ? Math.min(100, Math.max(limit * 2, 30)) : limit * 2;
    const repoId = await repos.repoFilter(input);
    const prefix = input.pathPrefix?.replace(/^\/+/, '').replace(/[\\%_]/g, (m) => `\\${m}`);
    const filters = (sql: Queryable) => sql`
      c.org_id = ${input.orgId} AND r.enabled
      ${input.projectId ? sql`AND c.project_id = ${input.projectId}` : sql``}
      ${repoId ? sql`AND c.repo_id = ${repoId}` : sql``}
      ${input.language ? sql`AND c.language = ${input.language}` : sql``}
      ${prefix ? sql`AND c.path LIKE ${prefix + '%'}` : sql``}`;

    if (!vector) {
      const rows = perFile(await fulltextChunks(db, filters, query, pool)).slice(0, limit);
      return { hits: rows.map((r) => toHit(r, query, { rank: Number(r.rank), matchedBy: ['fulltext'] })), mode, fallback };
    }
    if (mode === 'semantic') {
      const rows = perFile(await semanticChunks(db, filters, vector, floor, pool)).slice(0, limit);
      return { hits: rows.map((r) => toHit(r, query, { rank: r.similarity, score: Math.max(0, Math.min(1, r.similarity)), matchedBy: ['semantic'] })), mode, fallback: null };
    }
    const [ft, sem] = await Promise.all([fulltextChunks(db, filters, query, pool), semanticChunks(db, filters, vector, floor, pool)]);
    const byId = new Map<string, ChunkRow>();
    for (const r of [...ft, ...sem]) byId.set(r.id, r);
    const fused = fuseRrf([
      { retriever: 'fulltext', ids: ft.map((r) => r.id) },
      { retriever: 'semantic', ids: sem.map((r) => r.id) },
    ]);
    const rows = perFile(fused.map((f) => ({ ...byId.get(f.id)!, f }))).slice(0, limit);
    return { hits: rows.map((r) => toHit(r, query, { rank: r.f.rrf, score: r.f.score, matchedBy: r.f.matchedBy })), mode: 'hybrid', fallback: null };
  }

  async function read(input: CodeReadInput): Promise<CodeFileContent | null> {
    await assertAccess(input.viewer, input.orgId, input.actingUserId);
    const path = input.path.replace(/^\/+/, '');
    const repoId = await repos.repoFilter(input);
    if (!repoId && !input.projectId) throw badRequest(sm('giveProjectFileRepository'));
    const [file] = await db<{ repoId: Id; projectId: Id; language: string; commit: string | null; source: string }[]>`
      SELECT f.repo_id, f.project_id, f.language, r.indexed_commit AS commit, r.source
      FROM knowledge_code_files f JOIN knowledge_code_repos r ON r.repo_id = f.repo_id JOIN project_repos pr ON pr.id = f.repo_id
      WHERE ${repoId ? db`f.repo_id = ${repoId}` : db`f.project_id = ${input.projectId!}`} AND f.path = ${path} AND r.enabled AND f.org_id = ${input.orgId}
      ORDER BY pr.is_primary DESC, pr.position, pr.created_at
      LIMIT 1`;
    if (!file?.commit) return null;
    const repo = await ctx.identity.getProjectRepo(file.repoId);
    if (!repo) return null;
    const { src } = resolve(repo);
    if (!src) return null;
    const dir = src.kind === 'path' ? await mirror.localDir(src.path).catch(() => null) : mirror.mirrorDir(file.repoId);
    if (!dir) return null;
    const buf = await mirror.readFile(dir, file.commit, path);
    if (!buf) return null;
    const all = buf.toString('utf8').replace(/\r\n?/g, '\n').split('\n');
    if (all.length && all[all.length - 1] === '') all.pop();
    const start = Math.max(1, Math.floor(input.startLine ?? 1));
    const end = Math.min(all.length, Math.floor(input.endLine ?? all.length), start + MAX_READ_LINES - 1);
    return {
      projectId: file.projectId,
      repoId: file.repoId,
      path,
      language: file.language,
      commit: file.commit,
      startLine: start,
      endLine: Math.max(start, end),
      totalLines: all.length,
      content: all.slice(start - 1, end).join('\n'),
      url: githubUrl(file.source, file.commit, path, start, end),
    };
  }

  return { search, read };
}
