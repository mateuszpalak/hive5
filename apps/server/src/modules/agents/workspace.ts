import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Id, Project, ProjectRepo } from '@hive/contracts';
import { createKeyedLock, gitEnv, HARDENED_GIT_ARGS } from '../../sdk.ts';
import { readRef, WorkspaceGit } from './workspace-git.ts';

const GIT_MAX_STDERR_BYTES = 64 * 1024;

export interface WorkspaceInfo {
  cwd: string;
  kind: 'worktree' | 'scratch' | 'custom';
  branch: string | null;
  note?: string;
  env?: Record<string, string>;
  repoId?: Id;
  startCommit?: string;
}

export type GitRunner = (args: string[], cwd: string, env?: Record<string, string>, input?: string) => Promise<string>;

const GIT_TIMEOUT_MS = 5 * 60_000;
const GIT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const defaultGit: GitRunner = (args, cwd, env = {}, input) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn('git', [...HARDENED_GIT_ARGS, ...args], { cwd, env: gitEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let failed: Error | null = null;
    const timer = setTimeout(() => {
      failed = new Error(`git ${args[0] ?? ''} timed out`);
      child.kill('SIGKILL');
    }, GIT_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > GIT_MAX_OUTPUT_BYTES && !failed) {
        failed = new Error(`git ${args[0] ?? ''} wrote too much output`);
        child.kill('SIGKILL');
      } else out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (err.reduce((n, c) => n + c.length, 0) < GIT_MAX_STDERR_BYTES) err.push(chunk);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failed) return reject(failed);
      if (code !== 0) return reject(new Error(Buffer.concat(err).toString('utf8').trim() || `git ${args[0] ?? ''} exited with ${code}`));
      resolvePromise(Buffer.concat(out).toString('utf8').trim());
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });

export interface GitHubAccess {
  repo?: string | null;
  token?: string | null;
}

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;

export function githubAuthEnv(token: string | null | undefined): Record<string, string> {
  if (!token) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const UUID_SEGMENT = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const CHECKOUT_PATH = new RegExp(`^(?:users/${UUID_SEGMENT}/)?(?:runs/)?${UUID_SEGMENT}$`);

export function repoSource(project: Pick<Project, 'settings'>, github: GitHubAccess = {}): { kind: 'path'; path: string } | { kind: 'url'; url: string } | null {
  const s = project.settings ?? {};
  if (typeof s['repoPath'] === 'string' && s['repoPath'] && isAbsolute(s['repoPath'])) return { kind: 'path', path: s['repoPath'] };
  if (typeof s['repoUrl'] === 'string' && /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(s['repoUrl'])) return { kind: 'url', url: s['repoUrl'] };
  if (typeof s.githubRepo === 'string' && GITHUB_REPO_RE.test(s.githubRepo)) return { kind: 'url', url: `https://github.com/${s.githubRepo}.git` };
  if (typeof github.repo === 'string' && GITHUB_REPO_RE.test(github.repo)) return { kind: 'url', url: `https://github.com/${github.repo}.git` };
  return null;
}

export function projectRepoSource(repo: Pick<ProjectRepo, 'sourceKind' | 'source'>): { kind: 'path'; path: string } | { kind: 'url'; url: string } | null {
  if (repo.sourceKind === 'path') return isAbsolute(repo.source) ? { kind: 'path', path: repo.source } : null;
  if (repo.sourceKind === 'url') return /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(repo.source) ? { kind: 'url', url: repo.source } : null;
  return GITHUB_REPO_RE.test(repo.source) ? { kind: 'url', url: `https://github.com/${repo.source}.git` } : null;
}

export class WorkspaceManager {
  readonly root: string;
  readonly reposRoot: string;
  readonly #git: GitRunner;
  readonly #locks = createKeyedLock();

  readonly #mirrorsRoot: string;

  readonly #trustedRoot: string;

  constructor(opts: { dataDir: string; git?: GitRunner }) {
    this.root = join(opts.dataDir, 'workspaces');
    this.reposRoot = join(opts.dataDir, 'repos');
    this.#mirrorsRoot = join(opts.dataDir, 'review-git');
    this.#trustedRoot = join(opts.dataDir, 'trusted-git');
    this.#git = opts.git ?? defaultGit;
  }

  #workspaceGit(trust: 'clone-only' | { repo: string }): WorkspaceGit {
    const trustCommonDir = trust === 'clone-only' ? null : async (commonDir: string) => (await realpath(join(trust.repo, '.git')).catch(() => null)) === commonDir;
    return new WorkspaceGit({ root: this.#mirrorsRoot, git: this.#git, trustCommonDir });
  }

  isAgentWorktree(cwd: string): boolean {
    const rel = relative(this.root, resolve(cwd));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
    let parts = rel.split(sep);
    if (parts[0] === 'users') {
      if (parts.length < 3 || !SAFE_ID.test(parts[1]!)) return false;
      parts = parts.slice(2);
    }
    if (parts.length === 2) return parts[0] === 'runs' && SAFE_ID.test(parts[1]!);
    return parts.length === 1 && SAFE_ID.test(parts[0]!) && !['agents', 'users', 'runs'].includes(parts[0]!);
  }

  baseRepoPath(project: Pick<Project, 'id' | 'settings'>, repo?: Pick<ProjectRepo, 'id' | 'sourceKind' | 'source'> | null): string | null {
    if (repo) {
      const src = projectRepoSource(repo);
      if (src?.kind === 'path') return src.path;
      if (!SAFE_ID.test(repo.id)) return null;
      const own = join(this.reposRoot, repo.id);
      const legacy = SAFE_ID.test(project.id) ? join(this.reposRoot, project.id) : null;
      return !existsSync(join(own, '.git')) && legacy && existsSync(join(legacy, '.git')) ? legacy : own;
    }
    const src = repoSource(project);
    if (src?.kind === 'path') return src.path;
    return SAFE_ID.test(project.id) ? join(this.reposRoot, project.id) : null;
  }

  async removeProjectFiles(input: { projectId: Id; repoIds: Id[]; checkouts: string[]; pathRepos: string[] }): Promise<void> {
    for (const dir of new Set(input.checkouts)) {
      const rel = relative(this.root, resolve(dir));
      if (!CHECKOUT_PATH.test(rel.split(sep).join('/'))) continue;
      await this.#workspaceGit('clone-only').removeMirror(join(this.root, rel));
      await rm(join(this.root, rel), { recursive: true, force: true });
    }
    for (const id of new Set([...input.repoIds, input.projectId])) {
      if (!SAFE_ID.test(id)) continue;
      await rm(join(this.reposRoot, id), { recursive: true, force: true });
      await rm(join(this.#trustedRoot, id), { recursive: true, force: true });
    }
    for (const repo of new Set(input.pathRepos)) {
      if (isAbsolute(repo) && existsSync(repo)) await this.#git(['worktree', 'prune'], repo).catch(() => '');
    }
  }

  async removeAgentWorktree(input: { cwd: string; project: Pick<Project, 'id' | 'settings'>; repo?: Pick<ProjectRepo, 'id' | 'sourceKind' | 'source'> | null; branch: string | null }): Promise<void> {
    if (!this.isAgentWorktree(input.cwd)) throw new Error('Not an agent worktree');
    const repo = this.baseRepoPath(input.project, input.repo);
    const cwd = resolve(input.cwd);
    const work = async () => {
      if (!existsSync(cwd)) return;
      const realCwd = await realpath(cwd).catch(() => cwd);
      const dotGit = await lstat(join(cwd, '.git')).catch(() => null);
      if (dotGit?.isFile()) {
        if (!repo) throw new Error('The base repository of the worktree is unknown');
        const linked = await this.#workspaceGit({ repo }).resolve(cwd);
        await this.#git(['worktree', 'remove', '--force', cwd], linked.commonDir);
        await this.#git(['worktree', 'prune'], linked.commonDir).catch(() => '');
        await this.#workspaceGit('clone-only').removeMirror(realCwd);
        return;
      }
      if (!dotGit?.isDirectory()) throw new Error('The worktree directory is not a git repository');
      if (input.branch) {
        if (!repo || !existsSync(repo)) throw new Error('Cannot keep the branch: the base repository is missing');
        await this.#keepBranch(cwd, repo, input.branch).catch((err: unknown) => {
          throw new Error(`Cannot keep branch ${input.branch} in the base repository: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
        });
      }
      await rm(cwd, { recursive: true, force: true });
      await this.#workspaceGit('clone-only').removeMirror(realCwd);
    };
    return repo ? this.#locks.run(repo, work) : work();
  }

  async #keepBranch(cwd: string, repo: string, branch: string): Promise<void> {
    const local = this.#workspaceGit('clone-only');
    const copy = await local.resolve(cwd);
    const sha = await readRef(copy, `refs/heads/${branch}`);
    if (!sha) throw new Error(`the branch ${branch} does not exist in the task copy`);
    const mirror = await local.mirror(copy, sha.length === 64 ? 'sha256' : 'sha1');
    const keep = `refs/hive/keep/${branch}`;
    await local.run(mirror, ['update-ref', keep, sha]);
    try {
      await this.#git(['fetch', '--no-tags', mirror, `${keep}:refs/heads/${branch}`], repo);
    } finally {
      await local.run(mirror, ['update-ref', '-d', keep]).catch(() => '');
    }
  }
}
