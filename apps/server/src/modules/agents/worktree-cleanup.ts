import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  DEFAULT_WORKTREE_MERGE_CLEANUP,
  roleAtLeast,
  type HiveNotification,
  type Id,
  type JsonObject,
  type OrgRole,
  type Project,
  type ProjectRepo,
  type WorktreeCleanup,
  type WorktreeCleanupBlocker,
  type WorktreeCleanupListing,
  type WorktreeCleanupStatus,
  type WorktreeMergeCleanup,
  worktreeCleanupSettingsBodySchema,
} from '@hive/contracts';
import type { ModuleContext, Localizable } from '../../sdk.ts';
import { conflict, forbidden, notFound, sm, renderLocalizable } from '../../sdk.ts';
import { defaultGit, type GitRunner, type WorkspaceManager } from './workspace.ts';

/**
 * PLQ-437: after a pull request from an agent's branch (`hive/task-<n>`, `hive/run-<id>`) is
 * merged on GitHub, its server worktree is removed (`auto`), offered for removal (`ask`, the
 * default) or left alone (`never`), per the organisation's "remove worktree after merge"
 * setting. The branch always stays.
 *
 * Trigger: `integration.event` from the GitHub app (`pull_request.closed` with `merged: true`),
 * i.e. a webhook verified with the org's secret. The payload is data: it only selects candidate
 * worktrees of the same org whose checked-out branch is the PR's head branch and whose
 * repository (D36: the run's or task's project repository) is the PR's repository. Nothing is removed automatically when something could be
 * lost: changed files, a HEAD that is not part of the merged PR, or an agent working there; then
 * the people who ran agents in the worktree (and admins) decide.
 *
 * Devices are not tracked: device runs work in the person's own checkout, and the detached
 * worktrees a device creates for parallel runs are removed when the run ends (hive5-core).
 */

const ACTIVE_RUN_STATUSES = ['queued', 'running', 'blocked', 'waiting_for_runner'] as const;
const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const BRANCH_RE = /^[\w./-]{1,200}$/;
const SHA_RE = /^[0-9a-f]{40,64}$/;

const mergedPullSchema = z.object({
  repo: z.string().regex(GITHUB_REPO_RE),
  pull_request: z.object({
    number: z.number().int().positive(),
    html_url: z.string().max(500).nullish(),
    merged: z.boolean(),
    head: z.object({ ref: z.string().regex(BRANCH_RE), sha: z.string().regex(SHA_RE).nullish() }),
  }),
});

/** `owner/name` of a GitHub URL (https or ssh), lower-cased; null for anything else */
export function githubRepoOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? m[1]!.toLowerCase() : null;
}

interface CleanupRow {
  id: Id;
  orgId: Id;
  taskId: Id | null;
  projectId: Id | null;
  workspace: string;
  branch: string;
  repo: string;
  pullNumber: number;
  pullUrl: string | null;
  headSha: string | null;
  status: WorktreeCleanupStatus;
  blockers: string[];
  automatic: boolean;
  notifyUserIds: Id[];
  error: string | null;
  decidedBy: Id | null;
  decidedAt: Date | null;
  createdAt: Date;
  repoId: Id | null;
  projectName?: string | null;
  decidedByName?: string | null;
}

interface Candidate {
  cwd: string;
  taskId: Id | null;
  projectId: Id | null;
  repoId: Id | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (d: Date | string | null): string | null => (d === null ? null : d instanceof Date ? d.toISOString() : d);

export type WorktreeCleanups = ReturnType<typeof createWorktreeCleanups>;

export function createWorktreeCleanups(ctx: ModuleContext, deps: { workspaces: WorkspaceManager; git?: GitRunner }) {
  const { db } = ctx;
  const git = deps.git ?? defaultGit;

  async function mode(orgId: Id): Promise<WorktreeMergeCleanup> {
    const [row] = await db<{ onMerge: WorktreeMergeCleanup }[]>`SELECT on_merge FROM agent_worktree_settings WHERE org_id = ${orgId}`;
    return row?.onMerge ?? DEFAULT_WORKTREE_MERGE_CLEANUP;
  }

  async function projectOf(id: Id | null): Promise<Project | null> {
    return id ? await ctx.identity.getProject(id).catch(() => null) : null;
  }

  async function projectRepo(id: Id | null, project: Project | null): Promise<ProjectRepo | null> {
    if (!id || !UUID_RE.test(id) || !project) return null;
    const repo = await ctx.identity.getProjectRepo(id).catch(() => null);
    return repo && repo.projectId === project.id ? repo : null;
  }

  /**
   * the GitHub repository an agent worktree belongs to: its D36 repository, else the project's
   * legacy settings, the GitHub mapping, then the worktree's origin
   */
  async function repoOfWorktree(orgId: Id, project: Project | null, repo: ProjectRepo | null, cwd: string): Promise<string | null> {
    if (repo) {
      if (repo.githubRepo && GITHUB_REPO_RE.test(repo.githubRepo)) return repo.githubRepo.toLowerCase();
      const fromSource = repo.sourceKind === 'url' ? githubRepoOf(repo.source) : null;
      if (fromSource) return fromSource;
      return githubRepoOf(await git(['config', '--get', 'remote.origin.url'], cwd).catch(() => ''));
    }
    const s = project?.settings ?? {};
    if (typeof s.githubRepo === 'string' && GITHUB_REPO_RE.test(s.githubRepo)) return s.githubRepo.toLowerCase();
    const fromUrl = githubRepoOf(typeof s['repoUrl'] === 'string' ? s['repoUrl'] : null);
    if (fromUrl) return fromUrl;
    if (project) {
      const mapped = await ctx.services
        .optional('automations')
        ?.githubAccess(orgId, project.id)
        .catch(() => null);
      if (mapped?.repo && GITHUB_REPO_RE.test(mapped.repo)) return mapped.repo.toLowerCase();
    }
    return githubRepoOf(await git(['config', '--get', 'remote.origin.url'], cwd).catch(() => ''));
  }

  async function taskTitle(taskId: Id | null): Promise<string | null> {
    if (!taskId) return null;
    const task = await ctx.services
      .optional('tasks')
      ?.getTask(taskId)
      .catch(() => null);
    return task?.title ?? null;
  }

  /** server agent worktrees of the org (from the latest run that worked in each of them) */
  async function candidates(orgId: Id): Promise<Candidate[]> {
    const rows = await db<{ cwd: string; taskId: string | null; projectId: string | null; repoId: string | null }[]>`
      SELECT DISTINCT ON (cwd) cwd, context ->> 'taskId' AS task_id, context ->> 'projectId' AS project_id, repo_id::text AS repo_id
      FROM agent_runs
      WHERE org_id = ${orgId} AND cwd IS NOT NULL AND (context ? 'taskId' OR repo_id IS NOT NULL)
      ORDER BY cwd, started_at DESC`;
    return rows.filter((r) => deps.workspaces.isAgentWorktree(r.cwd) && existsSync(join(r.cwd, '.git'))).map((r) => ({ cwd: r.cwd, taskId: r.taskId, projectId: r.projectId, repoId: r.repoId }));
  }

  async function activeRun(cwd: string): Promise<boolean> {
    const [row] = await db<{ id: Id }[]>`SELECT id FROM agent_runs WHERE cwd = ${cwd} AND status IN ${db(ACTIVE_RUN_STATUSES)} LIMIT 1`;
    return Boolean(row);
  }

  async function blockersOf(cwd: string, headSha: string | null): Promise<WorktreeCleanupBlocker[]> {
    const blockers: WorktreeCleanupBlocker[] = [];
    // core.fsmonitor off: repository config must not run programs on the server
    const status = await git(['-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=normal'], cwd).catch(() => null);
    if (status === null || status.trim()) blockers.push('dirty');
    const head = await git(['rev-parse', '--verify', 'HEAD^{commit}'], cwd).catch(() => '');
    let contained = Boolean(head && headSha && head === headSha);
    if (!contained && head && headSha) {
      const known = await git(['cat-file', '-e', `${headSha}^{commit}`], cwd).then(
        () => true,
        () => false,
      );
      contained =
        known &&
        (await git(['merge-base', '--is-ancestor', head, headSha], cwd).then(
          () => true,
          () => false,
        ));
    }
    if (!contained) blockers.push('unmerged_commits');
    if (await activeRun(cwd)) blockers.push('active_run');
    return blockers;
  }

  async function runners(orgId: Id, cwd: string): Promise<Id[]> {
    const rows = await db<{ userId: Id }[]>`
      SELECT DISTINCT r.acting_user_id AS user_id FROM agent_runs r
      JOIN org_members m ON m.org_id = r.org_id AND m.user_id = r.acting_user_id
      WHERE r.org_id = ${orgId} AND r.cwd = ${cwd}
      LIMIT 50`;
    return rows.map((r) => r.userId);
  }

  /** PLQ-485 (D42): each person gets the notification in their own language */
  async function notify(userIds: Id[], n: { title: Localizable; body: Localizable; link: string }): Promise<void> {
    for (const userId of new Set(userIds)) {
      const locale = await ctx.identity.localeOf(userId);
      const notification: HiveNotification = {
        id: randomUUID(),
        kind: 'agent',
        title: renderLocalizable(locale, n.title),
        body: renderLocalizable(locale, n.body),
        link: n.link,
        createdAt: new Date().toISOString(),
      };
      await ctx.bus.emit('notification', { notification }, { audience: { users: [userId] } });
    }
  }

  async function remove(row: CleanupRow): Promise<{ ok: true } | { ok: false; error: string }> {
    const project = await projectOf(row.projectId);
    if (!project) return { ok: false, error: 'The project of the worktree was not found' };
    const repo = await projectRepo(row.repoId, project);
    try {
      await deps.workspaces.removeAgentWorktree({ cwd: row.workspace, project, repo, branch: row.branch });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err instanceof Error ? err.message : String(err)).split('\n')[0]!.slice(0, 500) };
    }
  }

  const SELECT = (where: ReturnType<typeof db>) => db<CleanupRow[]>`
    SELECT c.*, p.name AS project_name, COALESCE(NULLIF(u.name, ''), u.email) AS decided_by_name
    FROM agent_worktree_cleanups c
    LEFT JOIN projects p ON p.id = c.project_id
    LEFT JOIN users u ON u.id = c.decided_by
    ${where}`;

  async function view(row: CleanupRow, viewer: { userId: Id; role: OrgRole | null }, titles: Map<Id, string | null>): Promise<WorktreeCleanup> {
    return {
      id: row.id,
      orgId: row.orgId,
      taskId: row.taskId,
      taskTitle: row.taskId ? (titles.get(row.taskId) ?? null) : null,
      projectId: row.projectId,
      projectName: row.projectName ?? null,
      repoId: row.repoId,
      branch: row.branch,
      repo: row.repo,
      pullNumber: row.pullNumber,
      pullUrl: row.pullUrl,
      status: row.status,
      blockers: row.blockers as WorktreeCleanupBlocker[],
      automatic: row.automatic,
      error: row.error,
      decidedBy: row.decidedBy,
      decidedByName: row.decidedByName ?? null,
      decidedAt: iso(row.decidedAt),
      createdAt: iso(row.createdAt)!,
      canDecide: row.status === 'pending' && canDecide(row, viewer),
    };
  }

  function canDecide(row: CleanupRow, viewer: { userId: Id; role: OrgRole | null }): boolean {
    return Boolean(viewer.role && (roleAtLeast(viewer.role, 'admin') || row.notifyUserIds.includes(viewer.userId)));
  }

  async function views(rows: CleanupRow[], viewer: { userId: Id; role: OrgRole | null }): Promise<WorktreeCleanup[]> {
    const titles = new Map<Id, string | null>();
    for (const id of new Set(rows.map((r) => r.taskId).filter((x): x is Id => Boolean(x)))) titles.set(id, await taskTitle(id));
    return Promise.all(rows.map((r) => view(r, viewer, titles)));
  }

  return {
    mode,

    /** `integration.event` from the GitHub app: a merged PR's head branch → matching agent worktrees */
    async onIntegrationEvent(ev: { orgId: Id; app: string; event: string; payload: JsonObject }): Promise<number> {
      if (ev.app !== 'github' || ev.event !== 'pull_request.closed') return 0;
      const parsed = mergedPullSchema.safeParse(ev.payload);
      if (!parsed.success || !parsed.data.pull_request.merged) return 0;
      const setting = await mode(ev.orgId);
      if (setting === 'never') return 0;
      const repo = parsed.data.repo.toLowerCase();
      const pull = parsed.data.pull_request;
      const headSha = pull.head.sha ?? null;
      let handled = 0;
      for (const c of await candidates(ev.orgId)) {
        const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], c.cwd).catch(() => '');
        if (branch !== pull.head.ref) continue;
        let projectId = c.projectId;
        let repoId = c.repoId;
        if ((!projectId || !repoId) && c.taskId) {
          const task = await ctx.services
            .optional('tasks')
            ?.getTask(c.taskId)
            .catch(() => null);
          if (task && task.orgId === ev.orgId) {
            projectId ??= task.projectId;
            repoId ??= task.repoId ?? null;
          }
        }
        const project = await projectOf(projectId);
        if (project && project.orgId !== ev.orgId) continue;
        const projRepo = await projectRepo(repoId, project);
        if ((await repoOfWorktree(ev.orgId, project, projRepo, c.cwd)) !== repo) continue;
        // a redelivered webhook (or the same PR seen again) does not reopen a decided worktree
        const [decided] = await db<{ id: Id }[]>`
          SELECT id FROM agent_worktree_cleanups
          WHERE org_id = ${ev.orgId} AND workspace = ${c.cwd} AND lower(repo) = ${repo} AND pull_number = ${pull.number} AND status <> 'pending'
          LIMIT 1`;
        if (decided) continue;
        const blockers = await blockersOf(c.cwd, headSha);
        const notifyUserIds = await runners(ev.orgId, c.cwd);
        const [row] = await db<CleanupRow[]>`
          INSERT INTO agent_worktree_cleanups (org_id, task_id, project_id, repo_id, workspace, branch, repo, pull_number, pull_url, head_sha, blockers, notify_user_ids)
          VALUES (${ev.orgId}, ${c.taskId && UUID_RE.test(c.taskId) ? c.taskId : null}, ${project?.id ?? null}, ${projRepo?.id ?? null}, ${c.cwd}, ${branch}, ${parsed.data.repo}, ${pull.number}, ${pull.html_url ?? null}, ${headSha},
                  ${blockers}::text[], ${notifyUserIds}::uuid[])
          ON CONFLICT (org_id, workspace) WHERE status = 'pending' DO UPDATE
            SET pull_number = EXCLUDED.pull_number, repo_id = EXCLUDED.repo_id, pull_url = EXCLUDED.pull_url, head_sha = EXCLUDED.head_sha, blockers = EXCLUDED.blockers, notify_user_ids = EXCLUDED.notify_user_ids
          RETURNING *, (xmax = 0) AS inserted`;
        if (!row) continue;
        handled++;
        if (setting === 'auto' && !blockers.length) {
          const result = await remove(row);
          await db`
            UPDATE agent_worktree_cleanups SET status = ${result.ok ? 'removed' : 'failed'}, automatic = true, error = ${result.ok ? null : result.error}, decided_at = now()
            WHERE id = ${row.id}`;
          await ctx.audit({ orgId: ev.orgId, actor: { kind: 'system' }, action: 'agent.worktree.removed', target: row.id, data: { branch, repo, pullNumber: pull.number, ok: result.ok } });
          ctx.log.info({ orgId: ev.orgId, branch, repo, pull: pull.number, ok: result.ok }, 'worktree of a merged PR removed');
          if (!result.ok) {
            await notify(notifyUserIds, {
              title: sm('notify.worktreeRemoveFailed', { branch }),
              body: sm('notify.worktreeRemoveFailedBody', { number: pull.number, repo: parsed.data.repo, error: result.error }),
              link: '/settings?tab=agents-worktrees',
            });
          }
          continue;
        }
        if ((row as CleanupRow & { inserted?: boolean }).inserted) {
          await notify(notifyUserIds, {
            title: sm('notify.worktreeMerged', { number: pull.number, branch }),
            body: blockers.length ? sm('notify.worktreeMergedBlocked') : sm('notify.worktreeMergedBody'),
            link: '/settings?tab=agents-worktrees',
          });
        }
      }
      return handled;
    },

    async list(orgId: Id, viewer: { userId: Id; role: OrgRole | null }): Promise<WorktreeCleanupListing> {
      const admin = Boolean(viewer.role && roleAtLeast(viewer.role, 'admin'));
      const rows = await SELECT(
        db`WHERE c.org_id = ${orgId} ${admin ? db`` : db`AND ${viewer.userId}::uuid = ANY (c.notify_user_ids)`} ORDER BY (c.status = 'pending') DESC, c.created_at DESC LIMIT 100`,
      );
      return { onMerge: await mode(orgId), canManage: admin, cleanups: await views(rows, viewer) };
    },

    async setMode(orgId: Id, userId: Id, onMerge: WorktreeMergeCleanup): Promise<WorktreeMergeCleanup> {
      await db`
        INSERT INTO agent_worktree_settings (org_id, on_merge, updated_by) VALUES (${orgId}, ${onMerge}, ${userId})
        ON CONFLICT (org_id) DO UPDATE SET on_merge = EXCLUDED.on_merge, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'agent.worktree.settings', target: orgId, data: { onMerge } });
      return onMerge;
    },

    /** "Remove worktree" / "Keep" by a person who ran agents there, or an admin */
    async decide(orgId: Id, id: Id, viewer: { userId: Id; role: OrgRole | null }, action: 'remove' | 'keep'): Promise<WorktreeCleanup> {
      const [row] = await SELECT(db`WHERE c.id = ${id} AND c.org_id = ${orgId}`);
      if (!row || !viewer.role || (!roleAtLeast(viewer.role, 'admin') && !row.notifyUserIds.includes(viewer.userId))) throw notFound(sm('worktreeCleanupNotFound'));
      if (row.status !== 'pending') throw conflict(sm('worktreeAlreadyDecided'));
      if (!canDecide(row, viewer)) throw forbidden(sm('onlyPersonWhoRanAgentThere'));
      const status: WorktreeCleanupStatus = action === 'remove' ? 'removed' : 'kept';
      if (action === 'remove') {
        if (await activeRun(row.workspace)) throw conflict(sm('agentWorkingWorktreeNowTryAgain'));
        const result = await remove(row);
        if (!result.ok) {
          // stays pending with the reason: the person can fix it and try again, or keep it
          await db`UPDATE agent_worktree_cleanups SET error = ${result.error} WHERE id = ${id} AND status = 'pending'`;
          throw conflict(sm('couldNotRemoveWorktree', { error: result.error }));
        }
      }
      const [updated] = await db<{ id: Id }[]>`
        UPDATE agent_worktree_cleanups SET status = ${status}, error = NULL, decided_by = ${viewer.userId}, decided_at = now()
        WHERE id = ${id} AND status = 'pending' RETURNING id`;
      if (!updated) throw conflict(sm('worktreeAlreadyDecided'));
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: viewer.userId },
        action: action === 'remove' ? 'agent.worktree.removed' : 'agent.worktree.kept',
        target: id,
        data: { branch: row.branch, repo: row.repo, pullNumber: row.pullNumber },
      });
      const [fresh] = await SELECT(db`WHERE c.id = ${id}`);
      return (await views([fresh!], viewer))[0]!;
    },
  };
}

const cleanupIdParam = z.object({ cleanupId: z.string().uuid('Invalid identifier') });

/**
 * PLQ-437 routes (mounted at /api/agents):
 * - `GET /worktree-cleanups`: the setting and the cleanups the viewer may see (admins: all;
 *   others: those of worktrees they ran agents in)
 * - `PUT /worktree-cleanups/settings {onMerge}`: the on-merge setting (admins)
 * - `POST /worktree-cleanups/:id/remove` · `POST /worktree-cleanups/:id/keep`: the decision
 */
export function registerWorktreeCleanupRoutes(ctx: ModuleContext, cleanups: WorktreeCleanups): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  app.get('/worktree-cleanups', member, async (req) => {
    const org = auth.org(req);
    return cleanups.list(org.id, { userId: auth.user(req).id, role: org.role });
  });

  app.put('/worktree-cleanups/settings', admin, async (req) => {
    const org = auth.org(req);
    const body = worktreeCleanupSettingsBodySchema.parse(req.body);
    return { onMerge: await cleanups.setMode(org.id, auth.user(req).id, body.onMerge) };
  });

  for (const action of ['remove', 'keep'] as const) {
    app.post(`/worktree-cleanups/:cleanupId/${action}`, member, async (req) => {
      const { cleanupId } = cleanupIdParam.parse(req.params);
      const org = auth.org(req);
      return { cleanup: await cleanups.decide(org.id, cleanupId, { userId: auth.user(req).id, role: org.role }, action) };
    });
  }
}
