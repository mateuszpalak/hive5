import type {
  Actor,
  CodeFileContent,
  CodeIndexOverview,
  CodeReadInput,
  CodeRepoInfo,
  CodeRepoStatus,
  CodeSearchHit,
  CodeSearchInput,
  CodeSearchResult,
  Id,
  IsoDate,
  Project,
  SearchMode,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { forbidden } from '../../../sdk.ts';
import { canRead, type Viewer } from '../access.ts';
import { prefixTsQuery } from '../text.ts';
import type { SemanticIndex } from '../semantic/index.ts';
import { ModelUnavailableError, toSqlVector, type Embedder } from '../semantic/embedder.ts';
import { fuseRrf } from '../semantic/rrf.ts';
import { CODE_CHUNKER_VERSION, chunkCode, codeEmbedText } from './chunker.ts';
import { codeIndexConfig, type CodeIndexConfig } from './config.ts';
import { classifyPath, isBinary, languageOf, looksMinified, type SkipReason } from './files.ts';
import { CodeMirror, repoSourceOf, sourceKey, sourceLabel, validBranch, type RepoSource } from './git.ts';

export interface CodeIndexOptions {
  config?: CodeIndexConfig;
  /** chunks embedded per pass of the semantic indexer */
  embedBatch?: number;
  /** idle re-check of due repositories */
  pollMs?: number;
}

type ResolveViewer = (actor: Actor, orgId: Id, actingUserId?: Id) => Promise<Viewer>;

interface RepoRow {
  projectId: Id;
  orgId: Id;
  enabled: boolean;
  source: string;
  branch: string | null;
  status: Exclude<CodeRepoStatus, 'off'>;
  indexedCommit: string | null;
  files: number;
  bytes: number;
  skipped: Record<string, number>;
  truncated: boolean;
  lastError: string | null;
  lastSyncedAt: IsoDate | null;
}

interface ChunkRow {
  id: string;
  projectId: Id;
  projectName: string;
  path: string;
  language: string;
  startLine: number;
  endLine: number;
  symbol: string | null;
  content: string;
  commit: string | null;
  source: string;
}

const MAX_READ_LINES = 400;
const FAILED_RETRY_MS = 30 * 60_000;
/** chunk rows per INSERT */
const INSERT_BATCH = 200;

export type CodeIndex = ReturnType<typeof createCodeIndex>;

/** GitHub blob link of a line range ("github:owner/name@branch" sources only). */
export function githubUrl(source: string, commit: string | null, path: string, start?: number, end?: number): string | null {
  const m = /^github:([\w.-]+\/[\w.-]+)/.exec(source);
  if (!m || !commit) return null;
  const lines = start ? `#L${start}${end && end !== start ? `-L${end}` : ''}` : '';
  return `https://github.com/${m[1]}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}${lines}`;
}

/** A few lines of a chunk around the first line that contains a query term. */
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

/**
 * Code index of the knowledge module (Wiedza → Kod): per project opt-in, server-side shallow
 * mirror of the connected repository, language-aware chunks in `knowledge_code_chunks` with
 * full-text (always) and vectors (filled by the semantic indexer after documents and memories).
 */
export function createCodeIndex(
  ctx: Pick<ModuleContext, 'db' | 'bus' | 'log' | 'config' | 'services' | 'identity'>,
  semantic: SemanticIndex | null,
  resolveViewer: ResolveViewer,
  opts: CodeIndexOptions = {},
) {
  const { db, log } = ctx;
  const config = opts.config ?? codeIndexConfig();
  const mirror = new CodeMirror(ctx.config.dataDir);
  const embedBatchSize = opts.embedBatch ?? 32;
  const pollMs = opts.pollMs ?? 60_000;
  const indexKey = semantic?.indexKey ?? '';
  const sourceVersion = `#c${CODE_CHUNKER_VERSION}`;

  const queue: Id[] = [];
  const failedChunks = new Map<string, number>();
  let started = false;
  let stopped = false;
  let loop: Promise<void> | null = null;
  let wakeSleep: (() => void) | null = null;
  let timer: NodeJS.Timeout | null = null;
  let current: Id | null = null;

  // ---- repository resolution ---------------------------------------------------------------------

  async function githubAccess(orgId: Id, projectId: Id): Promise<{ repo: string | null; token: string | null }> {
    const automations = ctx.services.optional('automations');
    if (!automations) return { repo: null, token: null };
    try {
      return await automations.githubAccess(orgId, projectId);
    } catch (err) {
      log.debug({ err, projectId }, 'github access lookup failed');
      return { repo: null, token: null };
    }
  }

  async function resolve(project: Pick<Project, 'id' | 'orgId' | 'settings'>): Promise<{ src: RepoSource | null; branch: string | null; token: string | null }> {
    const access = await githubAccess(project.orgId, project.id);
    return { src: repoSourceOf(project.settings ?? {}, access.repo), branch: validBranch(project.settings?.defaultBranch), token: access.token };
  }

  // ---- status ------------------------------------------------------------------------------------

  async function loadRow(projectId: Id): Promise<RepoRow | null> {
    const [row] = await db<RepoRow[]>`SELECT * FROM knowledge_code_repos WHERE project_id = ${projectId}`;
    return row ?? null;
  }

  async function info(project: { id: Id; name: string; orgId: Id; settings: Project['settings'] }, row: RepoRow | null, counts?: { chunks: number; embedded: number }): Promise<CodeRepoInfo> {
    const { src, branch } = await resolve(project);
    const c =
      counts ??
      (
        await db<{ chunks: number; embedded: number }[]>`
          SELECT count(*)::int AS chunks, count(embedding)::int AS embedded FROM knowledge_code_chunks WHERE project_id = ${project.id}`
      )[0]!;
    const enabled = !!row?.enabled && config.enabled;
    return {
      projectId: project.id,
      projectName: project.name,
      source: src ? sourceLabel(src) : null,
      branch: row?.branch ?? branch,
      enabled,
      status: enabled ? (current === project.id ? 'syncing' : row!.status) : 'off',
      indexedCommit: row?.indexedCommit ?? null,
      files: row?.files ?? 0,
      bytes: row?.bytes ?? 0,
      chunks: c.chunks,
      embedded: c.embedded,
      skipped: row?.skipped ?? {},
      truncated: row?.truncated ?? false,
      lastError: row?.lastError ?? null,
      lastSyncedAt: row?.lastSyncedAt ?? null,
    };
  }

  async function emitStatus(projectId: Id): Promise<void> {
    try {
      const project = await ctx.identity.getProject(projectId);
      if (!project) return;
      const repo = await info(project, await loadRow(projectId));
      await ctx.bus.emit('knowledge.code.status', { orgId: project.orgId, repo }, { audience: { org: project.orgId } });
    } catch (err) {
      log.debug({ err, projectId }, 'code index status event failed');
    }
  }

  async function overview(orgId: Id, canManage: boolean): Promise<CodeIndexOverview> {
    const projects = await db<{ id: Id; name: string; orgId: Id; settings: Project['settings'] }[]>`
      SELECT id, name, org_id, settings FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL ORDER BY name`;
    const rows = await db<RepoRow[]>`SELECT * FROM knowledge_code_repos WHERE org_id = ${orgId}`;
    const counts = await db<{ projectId: Id; chunks: number; embedded: number }[]>`
      SELECT project_id, count(*)::int AS chunks, count(embedding)::int AS embedded FROM knowledge_code_chunks WHERE org_id = ${orgId} GROUP BY project_id`;
    const byProject = new Map(rows.map((r) => [r.projectId, r]));
    const countBy = new Map(counts.map((c) => [c.projectId, c]));
    const repos = await Promise.all(projects.map((p) => info(p, byProject.get(p.id) ?? null, countBy.get(p.id) ?? { chunks: 0, embedded: 0 })));
    return {
      available: config.enabled,
      unavailableReason: config.reason,
      semantic: !!semantic && (await semantic.isEnabled(orgId)),
      intervalMinutes: Math.round(config.intervalMs / 60_000),
      limits: { maxFileKb: Math.round(config.maxFileBytes / 1024), maxFiles: config.maxFiles, maxTotalMb: Math.round(config.maxTotalBytes / 1024 / 1024) },
      canManage,
      repos,
    };
  }

  // ---- settings ----------------------------------------------------------------------------------

  async function wipe(projectId: Id): Promise<void> {
    await db`DELETE FROM knowledge_code_files WHERE project_id = ${projectId}`;
    await mirror.remove(projectId).catch(() => {});
  }

  async function setEnabled(project: Pick<Project, 'id' | 'orgId'>, enabled: boolean, userId: Id | null): Promise<void> {
    await db`
      INSERT INTO knowledge_code_repos (project_id, org_id, enabled, status, enabled_by)
      VALUES (${project.id}, ${project.orgId}, ${enabled}, 'queued', ${userId})
      ON CONFLICT (project_id) DO UPDATE SET enabled = EXCLUDED.enabled, enabled_by = EXCLUDED.enabled_by,
        status = CASE WHEN EXCLUDED.enabled AND NOT knowledge_code_repos.enabled THEN 'queued' ELSE knowledge_code_repos.status END,
        updated_at = now()`;
    if (!enabled) {
      // switching off removes the indexed code (and the mirror) — nothing stays searchable
      await wipe(project.id);
      await db`UPDATE knowledge_code_repos SET source = '', indexed_commit = NULL, files = 0, bytes = 0, skipped = '{}', truncated = false,
        last_error = NULL, last_synced_at = NULL, status = 'queued' WHERE project_id = ${project.id}`;
    } else requestSync(project.id);
    await emitStatus(project.id);
  }

  function requestSync(projectId: Id): void {
    if (!queue.includes(projectId)) queue.push(projectId);
    wake();
  }

  // ---- sync --------------------------------------------------------------------------------------

  async function setStatus(projectId: Id, fields: Partial<Pick<RepoRow, 'status' | 'lastError'>> & { touch?: boolean }): Promise<void> {
    await db`
      UPDATE knowledge_code_repos SET
        status = coalesce(${fields.status ?? null}::text, status),
        last_error = ${fields.lastError === undefined ? db`last_error` : fields.lastError},
        last_synced_at = ${fields.touch ? db`now()` : db`last_synced_at`},
        updated_at = now()
      WHERE project_id = ${projectId}`;
  }

  /**
   * Bring the index of one project to the head of its branch. Incremental: files whose blob did
   * not change are kept (with their vectors); a different repository/branch wipes the index.
   * `scheduled` runs first compare the remote head with the indexed commit (no fetch when equal).
   */
  async function sync(projectId: Id, scheduled = false): Promise<void> {
    const row = await loadRow(projectId);
    if (!row?.enabled || !config.enabled) return;
    const project = await ctx.identity.getProject(projectId);
    if (!project) return;
    const { src, branch, token } = await resolve(project);
    if (!src) {
      if (row.source) await wipe(projectId);
      await db`UPDATE knowledge_code_repos SET status = 'no-repo', source = '', indexed_commit = NULL, files = 0, bytes = 0, skipped = '{}',
        last_error = NULL, last_synced_at = now(), updated_at = now() WHERE project_id = ${projectId}`;
      await emitStatus(projectId);
      return;
    }
    const key = sourceKey(src, branch) + sourceVersion;
    const sameSource = row.source === key;
    if (scheduled && sameSource && row.status === 'ready' && row.indexedCommit && row.branch) {
      const head = await mirror.remoteHead(src, row.branch, token);
      if (head && head === row.indexedCommit) {
        await setStatus(projectId, { touch: true });
        return;
      }
    }

    current = projectId;
    await setStatus(projectId, { status: 'syncing' });
    await emitStatus(projectId);
    const t0 = Date.now();
    try {
      if (!sameSource && row.source) await wipe(projectId);
      const checkout = await mirror.update(projectId, src, branch, token);
      if (sameSource && checkout.commit === row.indexedCommit && row.status !== 'error') {
        await db`UPDATE knowledge_code_repos SET status = 'ready', last_error = NULL, last_synced_at = now(), updated_at = now() WHERE project_id = ${projectId}`;
        return;
      }
      const entries = (await mirror.listTree(checkout.dir, checkout.commit)).sort((a, b) => a.path.localeCompare(b.path));
      const skipped: Record<string, number> = {};
      const skip = (r: SkipReason) => void (skipped[r] = (skipped[r] ?? 0) + 1);
      const selected: { path: string; sha: string; size: number; language: string; family: ReturnType<typeof languageOf> }[] = [];
      let total = 0;
      let truncated = false;
      for (const e of entries) {
        const c = classifyPath(e.path, e.size, config.maxFileBytes);
        if ('skip' in c) {
          skip(c.skip);
          continue;
        }
        if (selected.length >= config.maxFiles || total + e.size > config.maxTotalBytes) {
          truncated = true;
          skip('limit');
          continue;
        }
        total += e.size;
        selected.push({ path: e.path, sha: e.sha, size: e.size, language: c.language.id, family: c.language });
      }

      const existing = await db<{ id: string; path: string; blobSha: string }[]>`SELECT id, path, blob_sha FROM knowledge_code_files WHERE project_id = ${projectId}`;
      const have = new Map(existing.map((f) => [f.path, f]));
      const want = new Map(selected.map((s) => [s.path, s]));
      const stale = existing.filter((f) => want.get(f.path)?.sha !== f.blobSha).map((f) => f.id);
      const todo = selected.filter((s) => have.get(s.path)?.blobSha !== s.sha);
      if (stale.length) await db`DELETE FROM knowledge_code_files WHERE id = ANY(${stale}::bigint[])`;

      // read changed blobs and store files + chunks (embedding NULL → filled by the semantic indexer)
      const bySha = new Map<string, typeof todo>();
      for (const f of todo) bySha.set(f.sha, [...(bySha.get(f.sha) ?? []), f]);
      let added = 0;
      let removedLater = 0;
      for await (const blob of mirror.readBlobs(checkout.dir, [...bySha.keys()])) {
        if (stopped) throw new Error('Serwer się zatrzymuje');
        const files = bySha.get(blob.sha) ?? [];
        if (isBinary(blob.data)) {
          for (const _ of files) skip('binary');
          removedLater += files.length;
          continue;
        }
        const text = blob.data.toString('utf8');
        if (looksMinified(text)) {
          for (const _ of files) skip('vendored');
          removedLater += files.length;
          continue;
        }
        for (const f of files) {
          await storeFile(project, f, text);
          added += 1;
        }
      }
      const [stats] = await db<{ files: number; bytes: number }[]>`
        SELECT count(*)::int AS files, coalesce(sum(size), 0)::int AS bytes FROM knowledge_code_files WHERE project_id = ${projectId}`;
      await db`
        UPDATE knowledge_code_repos SET status = 'ready', source = ${key}, branch = ${checkout.branch}, indexed_commit = ${checkout.commit},
          files = ${stats!.files}, bytes = ${stats!.bytes}, skipped = ${db.json(skipped)}, truncated = ${truncated},
          last_error = NULL, last_synced_at = now(), updated_at = now()
        WHERE project_id = ${projectId}`;
      log.info({ projectId, commit: checkout.commit, added, removed: stale.length, skippedBinary: removedLater, ms: Date.now() - t0 }, 'code index synced');
      semantic?.wake();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn({ err, projectId }, 'code index sync failed');
      await setStatus(projectId, { status: 'error', lastError: message.slice(0, 500), touch: true });
    } finally {
      current = null;
      await emitStatus(projectId);
    }
  }

  async function storeFile(
    project: Pick<Project, 'id' | 'orgId'>,
    f: { path: string; sha: string; size: number; language: string; family: ReturnType<typeof languageOf> },
    text: string,
  ): Promise<void> {
    const chunks = chunkCode(text, { path: f.path, family: f.family!.family });
    const lines = text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    await db.begin(async (tx) => {
      const [file] = await tx<{ id: string }[]>`
        INSERT INTO knowledge_code_files (project_id, org_id, path, language, blob_sha, size, lines)
        VALUES (${project.id}, ${project.orgId}, ${f.path}, ${f.language}, ${f.sha}, ${f.size}, ${lines})
        ON CONFLICT (project_id, path) DO UPDATE SET language = EXCLUDED.language, blob_sha = EXCLUDED.blob_sha, size = EXCLUDED.size, lines = EXCLUDED.lines
        RETURNING id`;
      await tx`DELETE FROM knowledge_code_chunks WHERE file_id = ${file!.id}`;
      for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
        const rows = chunks.slice(i, i + INSERT_BATCH).map((c) => ({
          file_id: file!.id,
          project_id: project.id,
          org_id: project.orgId,
          path: f.path,
          language: f.language,
          chunk_index: c.index,
          start_line: c.startLine,
          end_line: c.endLine,
          symbol: c.symbol,
          context: c.context,
          content: c.content,
        }));
        await tx`INSERT INTO knowledge_code_chunks ${tx(rows)}`;
      }
    });
  }

  // ---- embeddings (called by the semantic indexer when docs and memories are up to date) -----------

  async function embedPending(embedder: Embedder): Promise<number> {
    const now = Date.now();
    for (const [id, until] of failedChunks) if (until <= now) failedChunks.delete(id);
    const skip = [...failedChunks.keys()];
    const rows = await db<{ id: string; path: string; symbol: string | null; context: string | null; content: string }[]>`
      SELECT c.id, c.path, c.symbol, c.context, c.content
      FROM knowledge_code_chunks c
      JOIN knowledge_code_repos r ON r.project_id = c.project_id AND r.enabled
      LEFT JOIN knowledge_settings ks ON ks.org_id = c.org_id
      WHERE c.embedding IS NULL AND coalesce(ks.semantic_enabled, true)
        AND NOT (c.id = ANY(${skip}::bigint[]))
      ORDER BY c.id
      LIMIT ${embedBatchSize}`;
    if (rows.length === 0) return 0;
    let vectors: Float32Array[];
    try {
      vectors = await embedder.embedPassages(rows.map((r) => codeEmbedText(r)));
    } catch (err) {
      if (err instanceof ModelUnavailableError || !embedder.ready) throw err;
      log.warn({ err }, 'embedding code chunks failed; skipped for now');
      for (const r of rows) failedChunks.set(r.id, Date.now() + FAILED_RETRY_MS);
      return rows.length;
    }
    await db.begin(async (tx) => {
      for (const [i, r] of rows.entries()) {
        await tx`UPDATE knowledge_code_chunks SET embedding = ${toSqlVector(vectors[i]!)}::vector, index_key = ${indexKey} WHERE id = ${r.id}`;
      }
    });
    return rows.length;
  }

  // ---- search ------------------------------------------------------------------------------------

  async function assertAccess(actor: Actor, orgId: Id, actingUserId?: Id): Promise<void> {
    const viewer = await resolveViewer(actor, orgId, actingUserId);
    // code of a project is as visible as the project's documents: every org member and agent
    if (!canRead({ orgId, scopeKind: 'project', userId: null, agentId: null }, viewer)) throw forbidden('Nie należysz do tej organizacji');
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
    const prefix = input.pathPrefix?.replace(/^\/+/, '').replace(/[\\%_]/g, (m) => `\\${m}`);
    const filters = (sql: Queryable) => sql`
      c.org_id = ${input.orgId} AND r.enabled
      ${input.projectId ? sql`AND c.project_id = ${input.projectId}` : sql``}
      ${input.language ? sql`AND c.language = ${input.language}` : sql``}
      ${prefix ? sql`AND c.path LIKE ${prefix + '%'}` : sql``}`;
    const cols = (sql: Queryable) =>
      sql`c.id::text AS id, c.project_id, p.name AS project_name, c.path, c.language, c.start_line, c.end_line, c.symbol, c.content, r.indexed_commit AS commit, r.source`;

    // a query that is one identifier ranks its declaration first (not just its uses)
    const declBoost = /^[A-Za-z_$][\w$]{1,100}$/.test(query)
      ? db`CASE WHEN c.content ~ ${String.raw`\m(function|def|fn|class|func|const|let|var|val|interface|type|struct|enum|trait|impl|module)\s+` + query.replace(/\$/g, String.raw`\$`) + String.raw`\M`} THEN 1 ELSE 0 END`
      : db`0`;
    const fulltext = async () => {
      const words = query.replace(/[/.:]+/g, ' ');
      return db<(ChunkRow & { rank: number })[]>`
        WITH q AS (SELECT websearch_to_tsquery('simple', knowledge_code_words(${words})) AS web, to_tsquery('simple', ${prefixTsQuery(words) ?? ''}) AS pre)
        SELECT ${cols(db)}, (ts_rank_cd(c.search, q.web) * 2 + ts_rank(c.search, q.pre) + ${declBoost})::float8 AS rank
        FROM knowledge_code_chunks c JOIN knowledge_code_repos r ON r.project_id = c.project_id JOIN projects p ON p.id = c.project_id, q
        WHERE ${filters(db)} AND (c.search @@ q.web OR (numnode(q.pre) > 0 AND c.search @@ q.pre))
        ORDER BY rank DESC, c.path, c.start_line
        LIMIT ${pool}`;
    };
    const semanticRows = async (vec: string) =>
      db.begin(async (tx) => {
        await tx`SELECT set_config('hnsw.ef_search', '200', true), set_config('hnsw.iterative_scan', 'relaxed_order', true)`;
        return tx<(ChunkRow & { similarity: number })[]>`
          SELECT * FROM (
            SELECT ${cols(tx)}, (1 - (c.embedding <=> ${vec}::vector))::float8 AS similarity
            FROM knowledge_code_chunks c JOIN knowledge_code_repos r ON r.project_id = c.project_id JOIN projects p ON p.id = c.project_id
            WHERE ${filters(tx)} AND c.embedding IS NOT NULL
            ORDER BY c.embedding <=> ${vec}::vector
            LIMIT ${pool}
          ) s WHERE s.similarity >= ${floor}`;
      });

    const toHit = (r: ChunkRow, extra: Pick<CodeSearchHit, 'rank'> & Partial<CodeSearchHit>): CodeSearchHit => {
      const snip = codeSnippet(r.content, r.startLine, query);
      return {
        id: r.id,
        projectId: r.projectId,
        projectName: r.projectName,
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
    };
    /** at most 2 chunks per file, so one big file does not take every slot */
    const perFile = <T extends { path: string; projectId: Id }>(rows: T[]): T[] => {
      const seen = new Map<string, number>();
      return rows.filter((r) => {
        const k = `${r.projectId}:${r.path}`;
        const n = (seen.get(k) ?? 0) + 1;
        seen.set(k, n);
        return n <= 2;
      });
    };

    if (!vector) {
      const rows = perFile(await fulltext()).slice(0, limit);
      return { hits: rows.map((r) => toHit(r, { rank: Number(r.rank), matchedBy: ['fulltext'] })), mode, fallback };
    }
    if (mode === 'semantic') {
      const rows = perFile(await semanticRows(vector)).slice(0, limit);
      return { hits: rows.map((r) => toHit(r, { rank: r.similarity, score: Math.max(0, Math.min(1, r.similarity)), matchedBy: ['semantic'] })), mode, fallback: null };
    }
    const [ft, sem] = await Promise.all([fulltext(), semanticRows(vector)]);
    const byId = new Map<string, ChunkRow>();
    for (const r of [...ft, ...sem]) byId.set(r.id, r);
    const fused = fuseRrf([
      { retriever: 'fulltext', ids: ft.map((r) => r.id) },
      { retriever: 'semantic', ids: sem.map((r) => r.id) },
    ]);
    const rows = perFile(fused.map((f) => ({ ...byId.get(f.id)!, f }))).slice(0, limit);
    return { hits: rows.map((r) => toHit(r, { rank: r.f.rrf, score: r.f.score, matchedBy: r.f.matchedBy })), mode: 'hybrid', fallback: null };
  }

  async function read(input: CodeReadInput): Promise<CodeFileContent | null> {
    await assertAccess(input.viewer, input.orgId, input.actingUserId);
    const path = input.path.replace(/^\/+/, '');
    const [file] = await db<{ language: string; commit: string | null; source: string; orgId: Id }[]>`
      SELECT f.language, r.indexed_commit AS commit, r.source, f.org_id
      FROM knowledge_code_files f JOIN knowledge_code_repos r ON r.project_id = f.project_id
      WHERE f.project_id = ${input.projectId} AND f.path = ${path} AND r.enabled AND f.org_id = ${input.orgId}`;
    // only files that are in the index can be read (skipped files — secrets, binaries — stay out)
    if (!file?.commit) return null;
    const project = await ctx.identity.getProject(input.projectId);
    if (!project) return null;
    const { src } = await resolve(project);
    if (!src) return null;
    const dir = src.kind === 'path' ? src.path : mirror.mirrorDir(input.projectId);
    const buf = await mirror.readFile(dir, file.commit, path);
    if (!buf) return null;
    const all = buf.toString('utf8').replace(/\r\n?/g, '\n').split('\n');
    if (all.length && all[all.length - 1] === '') all.pop();
    const start = Math.max(1, Math.floor(input.startLine ?? 1));
    const end = Math.min(all.length, Math.floor(input.endLine ?? all.length), start + MAX_READ_LINES - 1);
    return {
      projectId: input.projectId,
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

  // ---- loop --------------------------------------------------------------------------------------

  async function nextDue(): Promise<Id | null> {
    if (config.intervalMs <= 0) {
      const [first] = await db<{ projectId: Id }[]>`SELECT project_id FROM knowledge_code_repos WHERE enabled AND last_synced_at IS NULL LIMIT 1`;
      return first?.projectId ?? null;
    }
    const [row] = await db<{ projectId: Id }[]>`
      SELECT project_id FROM knowledge_code_repos
      WHERE enabled AND (last_synced_at IS NULL OR last_synced_at < now() - make_interval(secs => ${config.intervalMs / 1000}))
      ORDER BY last_synced_at NULLS FIRST LIMIT 1`;
    return row?.projectId ?? null;
  }

  async function runLoop(): Promise<void> {
    while (!stopped) {
      let worked = false;
      try {
        const manual = queue.shift();
        const id = manual ?? (await nextDue());
        if (id) {
          await sync(id, !manual);
          worked = true;
        }
      } catch (err) {
        log.warn({ err }, 'code index loop failed; retrying later');
      }
      if (stopped) break;
      if (worked || queue.length) {
        await new Promise((r) => setImmediate(r));
        continue;
      }
      await new Promise<void>((resolve) => {
        wakeSleep = resolve;
        timer = setTimeout(resolve, pollMs);
        timer.unref?.();
      });
      wakeSleep = null;
      if (timer) clearTimeout(timer);
      timer = null;
    }
  }

  function wake(): void {
    if (!started || stopped) return;
    wakeSleep?.();
  }

  async function start(): Promise<void> {
    if (started || stopped || !config.enabled) return;
    started = true;
    // vectors of another model / chunker are recomputed in the background
    if (indexKey) await db`UPDATE knowledge_code_chunks SET embedding = NULL, index_key = NULL WHERE embedding IS NOT NULL AND index_key IS DISTINCT FROM ${indexKey}`.catch(() => {});
    // a sync interrupted by a restart is retried
    await db`UPDATE knowledge_code_repos SET status = 'queued' WHERE status = 'syncing'`.catch(() => {});
    loop = runLoop().catch((err) => log.error({ err }, 'code indexer stopped'));
  }

  async function stop(): Promise<void> {
    stopped = true;
    wakeSleep?.();
    await loop;
  }

  /** Sync every queued project now (tests). */
  async function drainSync(): Promise<void> {
    for (;;) {
      const id = queue.shift() ?? (await nextDue());
      if (!id) return;
      await sync(id);
    }
  }

  /** Merged pull request on GitHub → re-sync the enabled projects indexing that repository. */
  async function refreshForGithubRepo(orgId: Id, repo: string | null): Promise<void> {
    if (!repo || !config.enabled) return;
    const rows = await db<{ projectId: Id }[]>`
      SELECT project_id FROM knowledge_code_repos
      WHERE org_id = ${orgId} AND enabled AND lower(regexp_replace(source, '[@#].*$', '')) = lower(${`github:${repo}`})`;
    for (const r of rows) requestSync(r.projectId);
  }

  if (semantic && config.enabled) semantic.addIndexer(embedPending);

  return { config, overview, setEnabled, requestSync, refreshForGithubRepo, sync, drainSync, embedPending, search, read, start, stop, wake, info, loadRow };
}
