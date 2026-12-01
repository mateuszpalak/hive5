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
  ProjectRepo,
  SearchMode,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../../sdk.ts';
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
  repoId: Id;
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

/** a repository with the name of its project (what the index shows and syncs) */
type IndexedRepo = ProjectRepo & { projectName: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
 * Code index of the knowledge module (Knowledge → Code): per repository opt-in (PLQ-454, D36: on by
 * default for a new primary repository), server-side shallow mirror of each repository, language-aware chunks in `knowledge_code_chunks` with
 * full-text (always) and vectors (filled by the semantic indexer after documents and memories).
 */
export function createCodeIndex(
  ctx: Pick<ModuleContext, 'db' | 'bus' | 'log' | 'config' | 'services' | 'identity'>,
  semantic: SemanticIndex | null,
  resolveViewer: ResolveViewer,
  opts: CodeIndexOptions = {},
) {
  const { db, log } = ctx;
  const config = opts.config ?? codeIndexConfig(ctx.config.moduleEnv);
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

  async function githubToken(orgId: Id, projectId: Id): Promise<string | null> {
    const automations = ctx.services.optional('automations');
    if (!automations) return null;
    try {
      return (await automations.githubAccess(orgId, projectId)).token;
    } catch (err) {
      log.debug({ err, projectId }, 'github access lookup failed');
      return null;
    }
  }

  function resolve(repo: Pick<ProjectRepo, 'sourceKind' | 'source' | 'defaultBranch'>): { src: RepoSource | null; branch: string | null } {
    return { src: repoSourceOf(repo), branch: validBranch(repo.defaultBranch) };
  }

  async function loadRepo(repoId: Id): Promise<IndexedRepo | null> {
    const repo = await ctx.identity.getProjectRepo(repoId);
    if (!repo) return null;
    const project = await ctx.identity.getProject(repo.projectId);
    return project ? { ...repo, projectName: project.name } : null;
  }

  /**
   * A repository reference from a person or an agent: its id, its slug (in `projectId`, or unique
   * in the org) or its GitHub name. Unknown or ambiguous references are refused, never guessed.
   */
  async function resolveRepoRef(orgId: Id, ref: string, projectId?: Id): Promise<ProjectRepo> {
    const r = ref.trim();
    const all = projectId ? await ctx.identity.listProjectRepos(projectId) : await ctx.identity.listOrgRepos(orgId);
    const repos = all.filter((x) => x.orgId === orgId);
    const lower = r.toLowerCase();
    const matches = UUID_RE.test(r) ? repos.filter((x) => x.id === lower) : r.includes('/') ? repos.filter((x) => x.githubRepo?.toLowerCase() === lower) : repos.filter((x) => x.slug === lower);
    if (matches.length === 1) return matches[0]!;
    if (matches.length === 0) throw notFound(projectId ? sm('noRepositoryNamedInProject', { name: r.slice(0, 120) }) : sm('noRepositoryNamed', { name: r.slice(0, 120) }));
    throw badRequest(sm('repositoryInSeveralProjects', { name: r.slice(0, 120) }));
  }

  /** `repoId` / `repo` of a search or read input → one repository id (undefined = no repository filter). */
  async function repoFilter(input: { orgId: Id; projectId?: Id; repoId?: Id; repo?: string }): Promise<Id | undefined> {
    if (input.repoId) {
      const repo = await ctx.identity.getProjectRepo(input.repoId);
      if (!repo || repo.orgId !== input.orgId || (input.projectId && repo.projectId !== input.projectId)) throw notFound(sm('noSuchRepository'));
      return repo.id;
    }
    if (input.repo?.trim()) return (await resolveRepoRef(input.orgId, input.repo, input.projectId)).id;
    return undefined;
  }

  // ---- status ------------------------------------------------------------------------------------

  async function loadRow(repoId: Id): Promise<RepoRow | null> {
    const [row] = await db<RepoRow[]>`SELECT * FROM knowledge_code_repos WHERE repo_id = ${repoId}`;
    return row ?? null;
  }

  /**
   * Rows for repositories that have none yet (a repository added since): D36 switches indexing on
   * by default for a primary repository only. Returns the ids that were switched on.
   */
  async function ensureRows(where: { projectId: Id } | { orgId: Id }): Promise<Id[]> {
    const rows = await db<{ repoId: Id; enabled: boolean }[]>`
      INSERT INTO knowledge_code_repos (repo_id, project_id, org_id, enabled, status)
      SELECT r.id, r.project_id, r.org_id, r.is_primary, 'queued' FROM project_repos r
      WHERE ${'projectId' in where ? db`r.project_id = ${where.projectId}` : db`r.org_id = ${where.orgId}`}
        AND NOT EXISTS (SELECT 1 FROM knowledge_code_repos k WHERE k.repo_id = r.id)
      ON CONFLICT (repo_id) DO NOTHING
      RETURNING repo_id, enabled`;
    return rows.filter((r) => r.enabled).map((r) => r.repoId);
  }

  async function info(repo: IndexedRepo, row: RepoRow | null, counts?: { chunks: number; embedded: number }): Promise<CodeRepoInfo> {
    const { src, branch } = resolve(repo);
    const c =
      counts ??
      (
        await db<{ chunks: number; embedded: number }[]>`
          SELECT count(*)::int AS chunks, count(embedding)::int AS embedded FROM knowledge_code_chunks WHERE repo_id = ${repo.id}`
      )[0]!;
    const enabled = !!row?.enabled && config.enabled;
    return {
      repoId: repo.id,
      repoName: repo.name,
      repoSlug: repo.slug,
      primary: repo.primary,
      projectId: repo.projectId,
      projectName: repo.projectName,
      source: src ? sourceLabel(src) : null,
      branch: row?.branch ?? branch,
      enabled,
      status: enabled ? (current === repo.id ? 'syncing' : row!.status) : 'off',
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

  async function repoInfo(repoId: Id): Promise<CodeRepoInfo | null> {
    const repo = await loadRepo(repoId);
    return repo ? info(repo, await loadRow(repoId)) : null;
  }

  async function emitStatus(repoId: Id): Promise<void> {
    try {
      const repo = await repoInfo(repoId);
      if (!repo) return;
      const orgId = (await ctx.identity.getProjectRepo(repoId))?.orgId;
      if (!orgId) return;
      await ctx.bus.emit('knowledge.code.status', { orgId, repo }, { audience: { org: orgId } });
    } catch (err) {
      log.debug({ err, repoId }, 'code index status event failed');
    }
  }

  async function overview(orgId: Id, canManage: boolean): Promise<CodeIndexOverview> {
    for (const id of await ensureRows({ orgId })) requestSync(id);
    const projects = await db<{ id: Id; name: string }[]>`SELECT id, name FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL ORDER BY name`;
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const all = (await ctx.identity.listOrgRepos(orgId)).filter((r) => names.has(r.projectId));
    const rows = await db<RepoRow[]>`SELECT * FROM knowledge_code_repos WHERE org_id = ${orgId}`;
    const counts = await db<{ repoId: Id; chunks: number; embedded: number }[]>`
      SELECT repo_id, count(*)::int AS chunks, count(embedding)::int AS embedded FROM knowledge_code_chunks WHERE org_id = ${orgId} GROUP BY repo_id`;
    const byRepo = new Map(rows.map((r) => [r.repoId, r]));
    const countBy = new Map(counts.map((c) => [c.repoId, c]));
    const repos = await Promise.all(all.map((r) => info({ ...r, projectName: names.get(r.projectId)! }, byRepo.get(r.id) ?? null, countBy.get(r.id) ?? { chunks: 0, embedded: 0 })));
    repos.sort((a, b) => a.projectName.localeCompare(b.projectName, 'pl') || Number(!!b.primary) - Number(!!a.primary) || (a.repoName ?? '').localeCompare(b.repoName ?? '', 'pl'));
    return {
      available: config.enabled,
      unavailableReason: config.reason,
      semantic: !!semantic && (await semantic.isEnabled(orgId)),
      intervalMinutes: Math.round(config.intervalMs / 60_000),
      limits: { maxFileKb: Math.round(config.maxFileBytes / 1024), maxFiles: config.maxFiles, maxTotalMb: Math.round(config.maxTotalBytes / 1024 / 1024) },
      canManage,
      repos,
      projects,
    };
  }

  // ---- settings ----------------------------------------------------------------------------------

  async function wipe(repoId: Id): Promise<void> {
    await db`DELETE FROM knowledge_code_files WHERE repo_id = ${repoId}`;
    await mirror.remove(repoId).catch(() => {});
  }

  async function setEnabled(repo: Pick<ProjectRepo, 'id' | 'orgId' | 'projectId'>, enabled: boolean, userId: Id | null): Promise<void> {
    await db`
      INSERT INTO knowledge_code_repos (repo_id, project_id, org_id, enabled, status, enabled_by)
      VALUES (${repo.id}, ${repo.projectId}, ${repo.orgId}, ${enabled}, 'queued', ${userId})
      ON CONFLICT (repo_id) DO UPDATE SET enabled = EXCLUDED.enabled, enabled_by = EXCLUDED.enabled_by,
        status = CASE WHEN EXCLUDED.enabled AND NOT knowledge_code_repos.enabled THEN 'queued' ELSE knowledge_code_repos.status END,
        updated_at = now()`;
    if (!enabled) {
      // switching off removes the indexed code (and the mirror): nothing stays searchable
      await wipe(repo.id);
      await db`UPDATE knowledge_code_repos SET source = '', indexed_commit = NULL, files = 0, bytes = 0, skipped = '{}', truncated = false,
        last_error = NULL, last_synced_at = NULL, status = 'queued' WHERE repo_id = ${repo.id}`;
    } else requestSync(repo.id);
    await emitStatus(repo.id);
  }

  function requestSync(repoId: Id): void {
    if (!queue.includes(repoId)) queue.push(repoId);
    wake();
  }

  /**
   * The project's repositories changed (added, edited, removed, primary moved): new repositories
   * get their row (the primary one switched on), enabled ones re-check their source, and mirrors
   * of removed repositories are deleted.
   */
  async function onProjectReposChanged(projectId: Id): Promise<void> {
    await ensureRows({ projectId });
    const rows = await db<{ repoId: Id }[]>`SELECT repo_id FROM knowledge_code_repos WHERE project_id = ${projectId} AND enabled`;
    for (const r of rows) requestSync(r.repoId);
    await pruneMirrors();
  }

  async function pruneMirrors(): Promise<void> {
    const keep = await db<{ repoId: Id }[]>`SELECT repo_id FROM knowledge_code_repos WHERE enabled`;
    await mirror.prune(new Set(keep.map((k) => k.repoId))).catch((err) => log.debug({ err }, 'code index mirror cleanup failed'));
  }

  // ---- sync --------------------------------------------------------------------------------------

  async function setStatus(repoId: Id, fields: Partial<Pick<RepoRow, 'status' | 'lastError'>> & { touch?: boolean }): Promise<void> {
    await db`
      UPDATE knowledge_code_repos SET
        status = coalesce(${fields.status ?? null}::text, status),
        last_error = ${fields.lastError === undefined ? db`last_error` : fields.lastError},
        last_synced_at = ${fields.touch ? db`now()` : db`last_synced_at`},
        updated_at = now()
      WHERE repo_id = ${repoId}`;
  }

  /**
   * Bring the index of one repository to the head of its branch. Incremental: files whose blob did
   * not change are kept (with their vectors); a different source/branch wipes the index.
   * `scheduled` runs first compare the remote head with the indexed commit (no fetch when equal).
   */
  async function sync(repoId: Id, scheduled = false): Promise<void> {
    const row = await loadRow(repoId);
    if (!row?.enabled || !config.enabled) return;
    const repo = await loadRepo(repoId);
    if (!repo) return;
    const { src, branch } = resolve(repo);
    if (!src) {
      if (row.source) await wipe(repoId);
      await db`UPDATE knowledge_code_repos SET status = 'no-repo', source = '', indexed_commit = NULL, files = 0, bytes = 0, skipped = '{}',
        last_error = NULL, last_synced_at = now(), updated_at = now() WHERE repo_id = ${repoId}`;
      await emitStatus(repoId);
      return;
    }
    const token = src.kind === 'url' && src.url.startsWith('https://github.com/') ? await githubToken(repo.orgId, repo.projectId) : null;
    const key = sourceKey(src, branch) + sourceVersion;
    const sameSource = row.source === key;
    if (scheduled && sameSource && row.status === 'ready' && row.indexedCommit && row.branch) {
      const head = await mirror.remoteHead(src, row.branch, token);
      if (head && head === row.indexedCommit) {
        await setStatus(repoId, { touch: true });
        return;
      }
    }

    current = repoId;
    await setStatus(repoId, { status: 'syncing' });
    await emitStatus(repoId);
    const t0 = Date.now();
    try {
      if (!sameSource && row.source) await wipe(repoId);
      const checkout = await mirror.update(repoId, src, branch, token);
      if (sameSource && checkout.commit === row.indexedCommit && row.status !== 'error') {
        await db`UPDATE knowledge_code_repos SET status = 'ready', last_error = NULL, last_synced_at = now(), updated_at = now() WHERE repo_id = ${repoId}`;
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

      const existing = await db<{ id: string; path: string; blobSha: string }[]>`SELECT id, path, blob_sha FROM knowledge_code_files WHERE repo_id = ${repoId}`;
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
        if (stopped) throw new Error('The server is stopping');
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
          await storeFile(repo, f, text);
          added += 1;
        }
      }
      const [stats] = await db<{ files: number; bytes: number }[]>`
        SELECT count(*)::int AS files, coalesce(sum(size), 0)::int AS bytes FROM knowledge_code_files WHERE repo_id = ${repoId}`;
      await db`
        UPDATE knowledge_code_repos SET status = 'ready', source = ${key}, branch = ${checkout.branch}, indexed_commit = ${checkout.commit},
          files = ${stats!.files}, bytes = ${stats!.bytes}, skipped = ${db.json(skipped)}, truncated = ${truncated},
          last_error = NULL, last_synced_at = now(), updated_at = now()
        WHERE repo_id = ${repoId}`;
      log.info({ repoId, projectId: repo.projectId, commit: checkout.commit, added, removed: stale.length, skippedBinary: removedLater, ms: Date.now() - t0 }, 'code index synced');
      semantic?.wake();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn({ err, repoId }, 'code index sync failed');
      await setStatus(repoId, { status: 'error', lastError: message.slice(0, 500), touch: true });
    } finally {
      current = null;
      await emitStatus(repoId);
    }
  }

  async function storeFile(
    repo: Pick<ProjectRepo, 'id' | 'orgId' | 'projectId'>,
    f: { path: string; sha: string; size: number; language: string; family: ReturnType<typeof languageOf> },
    text: string,
  ): Promise<void> {
    const chunks = chunkCode(text, { path: f.path, family: f.family!.family });
    const lines = text.length === 0 ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    await db.begin(async (tx) => {
      const [file] = await tx<{ id: string }[]>`
        INSERT INTO knowledge_code_files (repo_id, project_id, org_id, path, language, blob_sha, size, lines)
        VALUES (${repo.id}, ${repo.projectId}, ${repo.orgId}, ${f.path}, ${f.language}, ${f.sha}, ${f.size}, ${lines})
        ON CONFLICT (repo_id, path) DO UPDATE SET language = EXCLUDED.language, blob_sha = EXCLUDED.blob_sha, size = EXCLUDED.size, lines = EXCLUDED.lines
        RETURNING id`;
      await tx`DELETE FROM knowledge_code_chunks WHERE file_id = ${file!.id}`;
      for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
        const rows = chunks.slice(i, i + INSERT_BATCH).map((c) => ({
          file_id: file!.id,
          repo_id: repo.id,
          project_id: repo.projectId,
          org_id: repo.orgId,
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
      JOIN knowledge_code_repos r ON r.repo_id = c.repo_id AND r.enabled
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
    const repoId = await repoFilter(input);
    const prefix = input.pathPrefix?.replace(/^\/+/, '').replace(/[\\%_]/g, (m) => `\\${m}`);
    const filters = (sql: Queryable) => sql`
      c.org_id = ${input.orgId} AND r.enabled
      ${input.projectId ? sql`AND c.project_id = ${input.projectId}` : sql``}
      ${repoId ? sql`AND c.repo_id = ${repoId}` : sql``}
      ${input.language ? sql`AND c.language = ${input.language}` : sql``}
      ${prefix ? sql`AND c.path LIKE ${prefix + '%'}` : sql``}`;
    const cols = (sql: Queryable) =>
      sql`c.id::text AS id, c.project_id, p.name AS project_name, c.repo_id, pr.name AS repo_name, pr.slug AS repo_slug, c.path, c.language, c.start_line, c.end_line, c.symbol, c.content, r.indexed_commit AS commit, r.source`;

    // a query that is one identifier ranks its declaration first (not just its uses)
    const declBoost = /^[A-Za-z_$][\w$]{1,100}$/.test(query)
      ? db`CASE WHEN c.content ~ ${String.raw`\m(function|def|fn|class|func|const|let|var|val|interface|type|struct|enum|trait|impl|module)\s+` + query.replace(/\$/g, String.raw`\$`) + String.raw`\M`} THEN 1 ELSE 0 END`
      : db`0`;
    const fulltext = async () => {
      const words = query.replace(/[/.:]+/g, ' ');
      return db<(ChunkRow & { rank: number })[]>`
        WITH q AS (SELECT websearch_to_tsquery('simple', knowledge_code_words(${words})) AS web, to_tsquery('simple', ${prefixTsQuery(words) ?? ''}) AS pre)
        SELECT ${cols(db)}, (ts_rank_cd(c.search, q.web) * 2 + ts_rank(c.search, q.pre) + ${declBoost})::float8 AS rank
        FROM knowledge_code_chunks c JOIN knowledge_code_repos r ON r.repo_id = c.repo_id JOIN project_repos pr ON pr.id = c.repo_id JOIN projects p ON p.id = c.project_id, q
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
            FROM knowledge_code_chunks c JOIN knowledge_code_repos r ON r.repo_id = c.repo_id JOIN project_repos pr ON pr.id = c.repo_id JOIN projects p ON p.id = c.project_id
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
    };
    /** at most 2 chunks per file, so one big file does not take every slot */
    const perFile = <T extends { path: string; repoId: Id }>(rows: T[]): T[] => {
      const seen = new Map<string, number>();
      return rows.filter((r) => {
        const k = `${r.repoId}:${r.path}`;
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
    const repoId = await repoFilter(input);
    if (!repoId && !input.projectId) throw badRequest(sm('giveProjectFileRepository'));
    // with only a project: its primary repository first, then the others (by position)
    const [file] = await db<{ repoId: Id; projectId: Id; language: string; commit: string | null; source: string }[]>`
      SELECT f.repo_id, f.project_id, f.language, r.indexed_commit AS commit, r.source
      FROM knowledge_code_files f JOIN knowledge_code_repos r ON r.repo_id = f.repo_id JOIN project_repos pr ON pr.id = f.repo_id
      WHERE ${repoId ? db`f.repo_id = ${repoId}` : db`f.project_id = ${input.projectId!}`} AND f.path = ${path} AND r.enabled AND f.org_id = ${input.orgId}
      ORDER BY pr.is_primary DESC, pr.position, pr.created_at
      LIMIT 1`;
    // only files that are in the index can be read (skipped files such as secrets and binaries stay out)
    if (!file?.commit) return null;
    const repo = await ctx.identity.getProjectRepo(file.repoId);
    if (!repo) return null;
    const { src } = resolve(repo);
    if (!src) return null;
    const dir = src.kind === 'path' ? src.path : mirror.mirrorDir(file.repoId);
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

  // ---- loop --------------------------------------------------------------------------------------

  async function nextDue(): Promise<Id | null> {
    if (config.intervalMs <= 0) {
      const [first] = await db<{ repoId: Id }[]>`SELECT repo_id FROM knowledge_code_repos WHERE enabled AND last_synced_at IS NULL LIMIT 1`;
      return first?.repoId ?? null;
    }
    const [row] = await db<{ repoId: Id }[]>`
      SELECT repo_id FROM knowledge_code_repos
      WHERE enabled AND (last_synced_at IS NULL OR last_synced_at < now() - make_interval(secs => ${config.intervalMs / 1000}))
      ORDER BY last_synced_at NULLS FIRST LIMIT 1`;
    return row?.repoId ?? null;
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
    await adoptLegacyMirrors().catch((err) => log.warn({ err }, 'code index: moving pre-PLQ-454 mirrors failed'));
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

  /**
   * PLQ-454: a mirror made per project (`<projectId>.git`) belongs to the repository its index moved
   * to (migration 705: the project's primary repository). Mirrors nobody indexes are removed.
   */
  async function adoptLegacyMirrors(): Promise<void> {
    const rows = await db<{ repoId: Id; projectId: Id }[]>`SELECT repo_id, project_id FROM knowledge_code_repos WHERE enabled AND source <> ''`;
    for (const r of rows) if (await mirror.adopt(r.projectId, r.repoId)) log.info({ repoId: r.repoId, projectId: r.projectId }, 'code index mirror moved to its repository');
    await pruneMirrors();
  }

  /** Merged pull request on GitHub → re-sync the enabled repositories with that GitHub name. */
  async function refreshForGithubRepo(orgId: Id, repo: string | null): Promise<void> {
    if (!repo || !config.enabled) return;
    const rows = await db<{ repoId: Id }[]>`
      SELECT k.repo_id FROM knowledge_code_repos k JOIN project_repos pr ON pr.id = k.repo_id
      WHERE k.org_id = ${orgId} AND k.enabled AND lower(pr.github_repo) = lower(${repo})`;
    for (const r of rows) requestSync(r.repoId);
  }

  if (semantic && config.enabled) semantic.addIndexer(embedPending);

  return {
    config,
    overview,
    setEnabled,
    requestSync,
    refreshForGithubRepo,
    onProjectReposChanged,
    ensureRows,
    resolveRepoRef,
    sync,
    drainSync,
    embedPending,
    search,
    read,
    start,
    stop,
    wake,
    repoInfo,
    loadRepo,
    loadRow,
  };
}
