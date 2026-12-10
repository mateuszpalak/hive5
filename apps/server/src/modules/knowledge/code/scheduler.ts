import type { Id } from '@hive/contracts';
import { createWorkerLoop } from '../worker-loop.ts';
import type { CodeDeps } from './deps.ts';
import type { CodeRepos } from './repos.ts';

export function createCodeScheduler(deps: CodeDeps, repos: CodeRepos, sync: (repoId: Id, scheduled?: boolean) => Promise<void>, pollMs: number) {
  const { db, log, config, mirror, indexKey, moduleOn, state } = deps;
  const queue: Id[] = [];
  let loop: Promise<void> | null = null;

  async function nextDue(): Promise<Id | null> {
    if (config.intervalMs <= 0) {
      const [first] = await db<{ repoId: Id }[]>`SELECT repo_id FROM knowledge_code_repos k WHERE enabled AND last_synced_at IS NULL AND ${moduleOn()} LIMIT 1`;
      return first?.repoId ?? null;
    }
    const [row] = await db<{ repoId: Id }[]>`
      SELECT repo_id FROM knowledge_code_repos k
      WHERE enabled AND (last_synced_at IS NULL OR last_synced_at < now() - make_interval(secs => ${config.intervalMs / 1000})) AND ${moduleOn()}
      ORDER BY last_synced_at NULLS FIRST LIMIT 1`;
    return row?.repoId ?? null;
  }

  const worker = createWorkerLoop({
    pollMs,
    stopped: () => state.stopped,
    step: async () => {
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
      return worked || queue.length > 0;
    },
  });

  function wake(): void {
    if (!state.started || state.stopped) return;
    worker.wake();
  }

  function requestSync(repoId: Id): void {
    if (!queue.includes(repoId)) queue.push(repoId);
    wake();
  }

  async function pruneMirrors(): Promise<void> {
    const keep = await db<{ repoId: Id }[]>`SELECT repo_id FROM knowledge_code_repos WHERE enabled`;
    await mirror.prune(new Set(keep.map((k) => k.repoId))).catch((err) => log.debug({ err }, 'code index mirror cleanup failed'));
  }

  async function adoptLegacyMirrors(): Promise<void> {
    const rows = await db<{ repoId: Id; projectId: Id }[]>`SELECT repo_id, project_id FROM knowledge_code_repos WHERE enabled AND source <> ''`;
    for (const r of rows) if (await mirror.adopt(r.projectId, r.repoId)) log.info({ repoId: r.repoId, projectId: r.projectId }, 'code index mirror moved to its repository');
    await pruneMirrors();
  }

  return {
    wake,
    requestSync,
    pruneMirrors,
    async onProjectReposChanged(projectId: Id): Promise<void> {
      await repos.ensureRows({ projectId });
      const rows = await db<{ repoId: Id }[]>`SELECT repo_id FROM knowledge_code_repos WHERE project_id = ${projectId} AND enabled`;
      for (const r of rows) requestSync(r.repoId);
      await pruneMirrors();
    },
    async refreshForGithubRepo(orgId: Id, repo: string | null): Promise<void> {
      if (!repo || !config.enabled) return;
      const rows = await db<{ repoId: Id }[]>`
        SELECT k.repo_id FROM knowledge_code_repos k JOIN project_repos pr ON pr.id = k.repo_id
        WHERE k.org_id = ${orgId} AND k.enabled AND lower(pr.github_repo) = lower(${repo})`;
      for (const r of rows) requestSync(r.repoId);
    },
    async drainSync(): Promise<void> {
      for (;;) {
        const id = queue.shift() ?? (await nextDue());
        if (!id) return;
        await sync(id);
      }
    },
    async start(): Promise<void> {
      if (state.started || state.stopped || !config.enabled) return;
      state.started = true;
      if (indexKey) await db`UPDATE knowledge_code_chunks SET embedding = NULL, index_key = NULL WHERE embedding IS NOT NULL AND index_key IS DISTINCT FROM ${indexKey}`.catch(() => {});
      await db`UPDATE knowledge_code_repos SET status = 'queued' WHERE status = 'syncing'`.catch(() => {});
      await adoptLegacyMirrors().catch((err) => log.warn({ err }, 'code index: moving pre-PLQ-454 mirrors failed'));
      loop = worker.run().catch((err) => log.error({ err }, 'code indexer stopped'));
    },
    async stop(): Promise<void> {
      state.stopped = true;
      worker.wake();
      await loop;
    },
  };
}
