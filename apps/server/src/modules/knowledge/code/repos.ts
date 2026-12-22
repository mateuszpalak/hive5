import { UUID_RE, type CodeIndexOverview, type CodeRepoInfo, type Id, type ProjectRepo } from '@hive/contracts';
import { badRequest, notFound, sm } from '../../../sdk.ts';
import { sourceLabel } from './git.ts';
import { resolve, type CodeDeps, type IndexedRepo, type RepoRow } from './deps.ts';

export function createCodeRepos(deps: CodeDeps) {
  const { ctx, db, log, config, state } = deps;

  async function loadRepo(repoId: Id): Promise<IndexedRepo | null> {
    const repo = await ctx.identity.getProjectRepo(repoId);
    if (!repo) return null;
    const project = await ctx.identity.getProject(repo.projectId);
    return project ? { ...repo, projectName: project.name } : null;
  }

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

  async function repoFilter(input: { orgId: Id; projectId?: Id; repoId?: Id; repo?: string }): Promise<Id | undefined> {
    if (input.repoId) {
      const repo = await ctx.identity.getProjectRepo(input.repoId);
      if (!repo || repo.orgId !== input.orgId || (input.projectId && repo.projectId !== input.projectId)) throw notFound(sm('noSuchRepository'));
      return repo.id;
    }
    if (input.repo?.trim()) return (await resolveRepoRef(input.orgId, input.repo, input.projectId)).id;
    return undefined;
  }

  async function loadRow(repoId: Id): Promise<RepoRow | null> {
    const [row] = await db<RepoRow[]>`SELECT * FROM knowledge_code_repos WHERE repo_id = ${repoId}`;
    return row ?? null;
  }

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
      status: enabled ? (state.current === repo.id ? 'syncing' : row!.status) : 'off',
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

  return { loadRepo, resolveRepoRef, repoFilter, loadRow, ensureRows, info, repoInfo, emitStatus };
}

export type CodeRepos = ReturnType<typeof createCodeRepos>;

export function createCodeOverview(deps: CodeDeps, repos: CodeRepos, requestSync: (repoId: Id) => void) {
  const { ctx, db, config, semantic } = deps;

  return async function overview(orgId: Id, canManage: boolean): Promise<CodeIndexOverview> {
    for (const id of await repos.ensureRows({ orgId })) requestSync(id);
    const projects = await db<{ id: Id; name: string }[]>`SELECT id, name FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL ORDER BY name`;
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const all = (await ctx.identity.listOrgRepos(orgId)).filter((r) => names.has(r.projectId));
    const rows = await db<RepoRow[]>`SELECT * FROM knowledge_code_repos WHERE org_id = ${orgId}`;
    const counts = await db<{ repoId: Id; chunks: number; embedded: number }[]>`
      SELECT repo_id, count(*)::int AS chunks, count(embedding)::int AS embedded FROM knowledge_code_chunks WHERE org_id = ${orgId} GROUP BY repo_id`;
    const byRepo = new Map(rows.map((r) => [r.repoId, r]));
    const countBy = new Map(counts.map((c) => [c.repoId, c]));
    const list = await Promise.all(all.map((r) => repos.info({ ...r, projectName: names.get(r.projectId)! }, byRepo.get(r.id) ?? null, countBy.get(r.id) ?? { chunks: 0, embedded: 0 })));
    list.sort((a, b) => a.projectName.localeCompare(b.projectName, 'pl') || Number(!!b.primary) - Number(!!a.primary) || (a.repoName ?? '').localeCompare(b.repoName ?? '', 'pl'));
    return {
      available: config.enabled,
      unavailableReason: config.reason,
      semantic: !!semantic && (await semantic.isEnabled(orgId)),
      intervalMinutes: Math.round(config.intervalMs / 60_000),
      limits: { maxFileKb: Math.round(config.maxFileBytes / 1024), maxFiles: config.maxFiles, maxTotalMb: Math.round(config.maxTotalBytes / 1024 / 1024) },
      canManage,
      repos: list,
      projects,
    };
  };
}
