import type { Id, ProjectRepo } from '@hive/contracts';
import { BlockedRequestError, isModuleOn, RepoSourceError, UnresolvedHostError, type Db, type Logger } from '../../../sdk.ts';
import { chunkCode } from './chunker.ts';
import type { CodeIndexConfig } from './config.ts';
import { classifyPath, isBinary, languageOf, looksMinified, type SkipReason } from './files.ts';
import { sourceKey } from './git.ts';
import { resolve, type CodeCtx, type CodeDeps, type RepoRow } from './deps.ts';
import type { CodeRepos } from './repos.ts';

const INSERT_BATCH = 200;

type SelectedFile = { path: string; sha: string; size: number; language: string; family: ReturnType<typeof languageOf> };

function selectFiles(entries: { path: string; sha: string; size: number }[], config: CodeIndexConfig) {
  const skipped: Record<string, number> = {};
  const skip = (r: SkipReason) => void (skipped[r] = (skipped[r] ?? 0) + 1);
  const selected: SelectedFile[] = [];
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
  return { selected, skipped, skip, truncated };
}

const isRefusedSource = (err: unknown): boolean => err instanceof RepoSourceError || (err instanceof BlockedRequestError && !(err instanceof UnresolvedHostError));

async function storeFile(db: Db, repo: Pick<ProjectRepo, 'id' | 'orgId' | 'projectId'>, f: SelectedFile, text: string): Promise<void> {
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

async function githubToken(ctx: CodeCtx, log: Logger, orgId: Id, projectId: Id): Promise<string | null> {
  const github = ctx.services.optional('github');
  if (!github) return null;
  try {
    return (await github.access(orgId, projectId)).token;
  } catch (err) {
    log.debug({ err, projectId }, 'github access lookup failed');
    return null;
  }
}

export function createCodeSync(deps: CodeDeps, repos: CodeRepos) {
  const { ctx, db, log, config, mirror, semantic, sourceVersion, state } = deps;
  const { loadRow, loadRepo, emitStatus } = repos;

  async function wipe(repoId: Id): Promise<void> {
    await db`DELETE FROM knowledge_code_files WHERE repo_id = ${repoId}`;
    await mirror.remove(repoId).catch(() => {});
  }

  async function setStatus(repoId: Id, fields: Partial<Pick<RepoRow, 'status' | 'lastError'>> & { touch?: boolean }): Promise<void> {
    await db`
      UPDATE knowledge_code_repos SET
        status = coalesce(${fields.status ?? null}::text, status),
        last_error = ${fields.lastError === undefined ? db`last_error` : fields.lastError},
        last_synced_at = ${fields.touch ? db`now()` : db`last_synced_at`},
        updated_at = now()
      WHERE repo_id = ${repoId}`;
  }

  async function sync(repoId: Id, scheduled = false): Promise<void> {
    const row = await loadRow(repoId);
    if (!row?.enabled || !config.enabled) return;
    const repo = await loadRepo(repoId);
    if (!repo) return;
    if (!(await isModuleOn(ctx, repo.orgId, 'knowledge'))) return;
    const { src, branch } = resolve(repo);
    if (!src) {
      if (row.source) await wipe(repoId);
      await db`UPDATE knowledge_code_repos SET status = 'no-repo', source = '', indexed_commit = NULL, files = 0, bytes = 0, skipped = '{}',
        last_error = NULL, last_synced_at = now(), updated_at = now() WHERE repo_id = ${repoId}`;
      await emitStatus(repoId);
      return;
    }
    const token = src.kind === 'url' && src.url.startsWith('https://github.com/') ? await githubToken(ctx, log, repo.orgId, repo.projectId) : null;
    const key = sourceKey(src, branch) + sourceVersion;
    const sameSource = row.source === key;
    if (scheduled && sameSource && row.status === 'ready' && row.indexedCommit && row.branch) {
      const head = await mirror.remoteHead(src, row.branch, token);
      if (head && head === row.indexedCommit) {
        await setStatus(repoId, { touch: true });
        return;
      }
    }

    state.current = repoId;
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
      const { selected, skipped, skip, truncated } = selectFiles(entries, config);

      const existing = await db<{ id: string; path: string; blobSha: string }[]>`SELECT id, path, blob_sha FROM knowledge_code_files WHERE repo_id = ${repoId}`;
      const have = new Map(existing.map((f) => [f.path, f]));
      const want = new Map(selected.map((s) => [s.path, s]));
      const stale = existing.filter((f) => want.get(f.path)?.sha !== f.blobSha).map((f) => f.id);
      const todo = selected.filter((s) => have.get(s.path)?.blobSha !== s.sha);
      if (stale.length) await db`DELETE FROM knowledge_code_files WHERE id = ANY(${stale}::bigint[])`;

      const bySha = new Map<string, typeof todo>();
      for (const f of todo) bySha.set(f.sha, [...(bySha.get(f.sha) ?? []), f]);
      let added = 0;
      let removedLater = 0;
      for await (const blob of mirror.readBlobs(checkout.dir, [...bySha.keys()])) {
        if (state.stopped) throw new Error('The server is stopping');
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
          await storeFile(db, repo, f, text);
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
      if (isRefusedSource(err)) await wipe(repoId);
      await setStatus(repoId, { status: 'error', lastError: message.slice(0, 500), touch: true });
    } finally {
      state.current = null;
      await emitStatus(repoId);
    }
  }

  return { wipe, sync };
}

export function createCodeToggle(deps: CodeDeps, repos: CodeRepos, wipe: (repoId: Id) => Promise<void>, requestSync: (repoId: Id) => void) {
  const { db } = deps;

  return async function setEnabled(repo: Pick<ProjectRepo, 'id' | 'orgId' | 'projectId'>, enabled: boolean, userId: Id | null): Promise<void> {
    await db`
      INSERT INTO knowledge_code_repos (repo_id, project_id, org_id, enabled, status, enabled_by)
      VALUES (${repo.id}, ${repo.projectId}, ${repo.orgId}, ${enabled}, 'queued', ${userId})
      ON CONFLICT (repo_id) DO UPDATE SET enabled = EXCLUDED.enabled, enabled_by = EXCLUDED.enabled_by,
        status = CASE WHEN EXCLUDED.enabled AND NOT knowledge_code_repos.enabled THEN 'queued' ELSE knowledge_code_repos.status END,
        updated_at = now()`;
    if (!enabled) {
      await wipe(repo.id);
      await db`UPDATE knowledge_code_repos SET source = '', indexed_commit = NULL, files = 0, bytes = 0, skipped = '{}', truncated = false,
        last_error = NULL, last_synced_at = NULL, status = 'queued' WHERE repo_id = ${repo.id}`;
    } else requestSync(repo.id);
    await repos.emitStatus(repo.id);
  };
}
