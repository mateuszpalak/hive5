import { GITHUB_REPO_RE, parseDeviceWorkspace, type Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { ReviewGit } from './review-git.ts';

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

export async function pushAccepted(
  ctx: ModuleContext,
  git: ReviewGit,
  row: { orgId: Id; projectId: Id | null; workspace: string },
  commit: { sha: string; branch: string },
  runId: Id | null,
): Promise<PushOutcome> {
  const onDevice = parseDeviceWorkspace(row.workspace) !== null;
  const githubRepo = onDevice ? await reviewGithubRepo(ctx, { orgId: row.orgId, projectId: row.projectId, runId }) : null;
  const origin = onDevice ? (githubRepo ? `https://github.com/${githubRepo}.git` : null) : await git.originUrl(row.workspace);
  if (!origin) {
    return { pushed: false, pushError: onDevice ? 'This repository is not linked to GitHub: push the branch yourself.' : null, url: null };
  }
  const github = row.projectId
    ? await ctx.services
        .optional('github')
        ?.access(row.orgId, row.projectId)
        .catch(() => null)
    : null;
  try {
    await git.push(row.workspace, commit.branch, github?.token ? { HIVE_GIT_TOKEN: github.token } : {}, { sha: commit.sha, githubRepo });
    return { pushed: true, pushError: null, url: pullRequestUrl(origin, commit.branch) };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).replace(/https:\/\/[^@\s]+@/g, 'https://').slice(0, MAX_PUSH_ERROR);
    return { pushed: false, pushError: `Could not push the branch: ${message}`, url: null };
  }
}
