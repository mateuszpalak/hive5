import { GITHUB_REPO_RE, parseDeviceWorkspace, type Id } from '@hive/contracts';
import { resolveGitRemote, type ModuleContext } from '../../sdk.ts';
import type { ReviewGit } from './review-git.ts';
import { projectRepoSource, repoSource, type GitHubAccess } from './workspace.ts';

const MAX_PUSH_ERROR = 300;

export function pullRequestUrl(origin: string | null, branch: string): string | null {
  const m = origin ? /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(origin) : null;
  return m ? `https://github.com/${m[1]}/pull/new/${branch.split('/').map(encodeURIComponent).join('/')}` : null;
}

const githubSlug = (s: unknown): string | null => (typeof s === 'string' && GITHUB_REPO_RE.test(s) ? s : null);

export async function reviewGithubRepo(ctx: ModuleContext, input: { orgId: Id; projectId: Id | null; runId: Id | null }): Promise<string | null> {
  if (input.runId) {
    const [run] = await ctx.db<{ repoId: Id | null }[]>`SELECT repo_id FROM agent_runs WHERE id = ${input.runId}`;
    const repo = run?.repoId ? await ctx.identity.getProjectRepo(run.repoId).catch(() => null) : null;
    if (repo && repo.projectId === input.projectId && githubSlug(repo.githubRepo)) return repo.githubRepo;
  }
  if (!input.projectId) return null;
  const project = await ctx.identity.getProject(input.projectId).catch(() => null);
  if (project?.orgId === input.orgId && githubSlug(project.settings.githubRepo)) return project.settings.githubRepo ?? null;
  const access = await ctx.services
    .optional('github')
    ?.access(input.orgId, input.projectId)
    .catch(() => null);
  return githubSlug(access?.repo);
}

export interface PushOutcome {
  pushed: boolean;
  pushError: string | null;
  url: string | null;
}

async function serverPushUrl(ctx: ModuleContext, input: { workspace: string; projectId: Id | null; github: GitHubAccess }): Promise<string | null> {
  const [run] = await ctx.db<{ repoId: string | null }[]>`
    SELECT coalesce(repo_id::text, context ->> 'repoId') AS repo_id FROM agent_runs WHERE cwd = ${input.workspace} ORDER BY started_at DESC LIMIT 1`;
  const project = input.projectId ? await ctx.identity.getProject(input.projectId).catch(() => null) : null;
  if (!project) return null;
  const stored = run?.repoId ? await ctx.identity.getProjectRepo(run.repoId).catch(() => null) : null;
  const src = stored && stored.projectId === project.id ? projectRepoSource(stored) : repoSource(project, input.github);
  return src?.kind === 'url' ? src.url : null;
}

export async function pushAccepted(
  ctx: ModuleContext,
  git: ReviewGit,
  row: { orgId: Id; projectId: Id | null; workspace: string },
  commit: { sha: string; branch: string },
  runId: Id | null,
): Promise<PushOutcome> {
  const github = row.projectId
    ? await ctx.services
        .optional('github')
        ?.access(row.orgId, row.projectId)
        .catch(() => null)
    : null;
  const onDevice = parseDeviceWorkspace(row.workspace) !== null;
  const githubRepo = onDevice ? await reviewGithubRepo(ctx, { orgId: row.orgId, projectId: row.projectId, runId }) : null;
  const target = onDevice ? (githubRepo ? `https://github.com/${githubRepo}.git` : null) : await serverPushUrl(ctx, { workspace: row.workspace, projectId: row.projectId, github: github ?? {} });
  if (!target) {
    return { pushed: false, pushError: onDevice ? 'This repository is not linked to GitHub: push the branch yourself.' : null, url: null };
  }
  try {
    if (onDevice && githubRepo) await git.pushFromDevice(row.workspace, { branch: commit.branch, sha: commit.sha, githubRepo });
    else await git.pushTo(row.workspace, { branch: commit.branch, sha: commit.sha, target: { ...(await resolveGitRemote(ctx.config.repoSources, target)), token: github?.token ?? null } });
    return { pushed: true, pushError: null, url: pullRequestUrl(target, commit.branch) };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).replace(/https:\/\/[^@\s]+@/g, 'https://').slice(0, MAX_PUSH_ERROR);
    return { pushed: false, pushError: `Could not push the branch: ${message}`, url: null };
  }
}
