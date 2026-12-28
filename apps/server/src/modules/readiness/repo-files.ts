import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PROJECT_BRANCH_RE, type GithubBranchHead, type GithubRead, type GithubReadFailure, type ProjectRepo, type ReadinessReason, type RepoFileList } from '@hive/contracts';
import { gitEnv, HARDENED_GIT_ARGS, RepoSourceError, resolveLocalRepo, type ModuleContext } from '../../sdk.ts';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;
const MAX_LIST_BYTES = 32 * 1024 * 1024;
const OFFLINE_GIT_ARGS = [...HARDENED_GIT_ARGS, '-c', 'protocol.allow=never'];

export const READ_LIMITS = { entries: 50_000, files: 16, fileBytes: 256 * 1024 } as const;

export interface RepoFiles extends RepoFileList {
  read(sha: string): Promise<string | null>;
}

export interface OpenedRepo {
  branch: string | null;
  commit: string | null;
  files: RepoFiles | ReadinessReason<'unknown'>;
  github: GithubRead<GithubBranchHead> | null;
}

export type RepoFilesContext = Pick<ModuleContext, 'services' | 'config' | 'log'>;

const GITHUB_FAILURES: Record<GithubReadFailure, ReadinessReason<'unknown'>> = {
  not_connected: 'github_off',
  no_access: 'github_no_access',
  no_branch: 'no_branch',
  failed: 'read_failed',
};
export const githubFailure = (reason: GithubReadFailure): ReadinessReason<'unknown'> => GITHUB_FAILURES[reason];

const bounded = (list: RepoFileList): RepoFileList => ({ entries: list.entries.slice(0, READ_LIMITS.entries), truncated: list.truncated || list.entries.length > READ_LIMITS.entries });

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...OFFLINE_GIT_ARGS, ...args], { cwd, env: gitEnv({ GIT_NO_LAZY_FETCH: '1' }), timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_LIST_BYTES });
  return stdout;
}

function parseTree(out: string): RepoFileList['entries'] {
  return out.split('\0').flatMap((record) => {
    const match = /^\d+ blob ([0-9a-f]+) +(\d+)\t(.+)$/s.exec(record);
    return match ? [{ sha: match[1]!, size: Number(match[2]), path: match[3]! }] : [];
  });
}

async function openServerFolder(ctx: RepoFilesContext, repo: ProjectRepo): Promise<Omit<OpenedRepo, 'github'>> {
  const nothing = { branch: null, commit: null };
  try {
    const dir = await resolveLocalRepo(ctx.config.repoSources, repo.source.trim());
    const branch = repo.defaultBranch ?? (await git(dir, ['symbolic-ref', '--short', 'HEAD'])).trim();
    if (!PROJECT_BRANCH_RE.test(branch)) return { ...nothing, files: 'no_branch' };
    const commit = await git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).then(
      (out) => out.trim(),
      () => null,
    );
    if (!commit) return { ...nothing, branch, files: 'no_branch' };
    const list = bounded({ entries: parseTree(await git(dir, ['ls-tree', '-r', '-l', '-z', '--full-tree', commit])), truncated: false });
    return { branch, commit, files: { ...list, read: (sha) => git(dir, ['cat-file', 'blob', sha]).catch(() => null) } };
  } catch (err) {
    ctx.log.debug({ err, repoId: repo.id }, 'reading a repository in a server folder failed');
    return { ...nothing, files: err instanceof RepoSourceError ? 'server_folder' : 'read_failed' };
  }
}

async function githubFiles(ctx: RepoFilesContext, repo: ProjectRepo, commit: string): Promise<OpenedRepo['files']> {
  const github = ctx.services.optional('github');
  const list = await github?.listFiles(repo.orgId, repo.id, commit);
  if (!github || !list) return 'github_off';
  if (!list.ok) return githubFailure(list.reason);
  return {
    ...bounded(list.value),
    read: async (sha) => {
      const blob = await github.readBlob(repo.orgId, repo.id, sha);
      return blob.ok ? blob.value : null;
    },
  };
}

export async function openRepo(ctx: RepoFilesContext, repo: ProjectRepo): Promise<OpenedRepo> {
  const github: OpenedRepo['github'] = !repo.githubRepo ? null : ((await ctx.services.optional('github')?.defaultBranchHead(repo.orgId, repo.id)) ?? { ok: false, reason: 'not_connected' });
  if (repo.sourceKind === 'path') return { ...(await openServerFolder(ctx, repo)), github };
  if (!github) return { branch: repo.defaultBranch, commit: null, files: 'other_host', github };
  if (!github.ok) return { branch: repo.defaultBranch, commit: null, files: githubFailure(github.reason), github };
  const { branch, commit } = github.value;
  return { branch, commit, files: await githubFiles(ctx, repo, commit), github };
}
