import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Id, Project, ProjectRepo } from '@hive/contracts';
import { createKeyedLock, gitEnv, HARDENED_GIT_ARGS, lstatIn, readFileIn, removeIn, writeFileIn, type Logger } from '../../sdk.ts';
import { indexForWrite, readHead, readRef, readRepoConfig, WorkspaceGit, type CommonDirTrust } from './workspace-git.ts';

const GIT_MAX_STDERR_BYTES = 64 * 1024;
const BASE_FETCH_ARGS = [
  '-c',
  'remote.origin.uploadpack=git-upload-pack',
  '-c',
  'core.sshCommand=ssh',
  '-c',
  'credential.helper=',
  '-c',
  'protocol.file.allow=never',
  '-c',
  'core.gitProxy=',
  '-c',
  'http.proxy=',
];
const REMOTE_LOOKUP_ARGS = ['-c', 'credential.helper=', '-c', 'core.sshCommand=ssh', '-c', 'core.gitProxy=', '-c', 'remote.origin.uploadpack=git-upload-pack'];
const LOCAL_FETCH_ONLY_ARGS = ['-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always'];
interface TrustedTip {
  sha: string;
  git: (args: string[]) => Promise<string>;
}

const TRUSTED_TIP_REF = 'refs/hive/trusted/tip';
const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_CLAUDE_SETTINGS_BYTES = 1024 * 1024;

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

export const GITHUB_CREDENTIAL_HELPER = '!f() { test "$1" = get && test -n "$HIVE_GIT_TOKEN" && echo username=x-access-token && echo "password=$HIVE_GIT_TOKEN"; }; f';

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

export function taskBranchName(task: { id: Id; number?: number | null }): string {
  return task.number ? `hive/task-${task.number}` : `hive/task-${task.id.slice(0, 8)}`;
}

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

export function runBranchName(runId: Id): string {
  return `hive/run-${runId.slice(0, 8)}`;
}

type RepoSource = { kind: 'path'; path: string } | { kind: 'url'; url: string };

interface CheckoutInput {
  project: Pick<Project, 'id' | 'settings'>;
  repo?: Pick<ProjectRepo, 'id' | 'sourceKind' | 'source' | 'defaultBranch'> | null;
  github?: GitHubAccess;
  owner?: Id;
}

export class WorkspaceManager {
  readonly root: string;
  readonly reposRoot: string;
  readonly #git: GitRunner;
  readonly #locks = createKeyedLock();

  readonly #mirrorsRoot: string;

  readonly #trustCommonDir: CommonDirTrust;
  readonly #log: Pick<Logger, 'warn'> | null;
  readonly #trustedRoot: string;

  constructor(opts: { dataDir: string; git?: GitRunner; trustCommonDir?: CommonDirTrust; log?: Pick<Logger, 'warn'> }) {
    this.#log = opts.log ?? null;
    this.root = join(opts.dataDir, 'workspaces');
    this.reposRoot = join(opts.dataDir, 'repos');
    this.#mirrorsRoot = join(opts.dataDir, 'review-git');
    this.#trustedRoot = join(opts.dataDir, 'trusted-git');
    this.#git = opts.git ?? defaultGit;
    this.#trustCommonDir =
      opts.trustCommonDir ??
      (async (commonDir: string) => {
        const repos = await realpath(this.reposRoot).catch(() => null);
        return repos !== null && commonDir.startsWith(repos + sep);
      });
  }

  #workspaceGit(trust: 'clone-only' | { repo: string } | 'known-repos'): WorkspaceGit {
    const trustCommonDir =
      trust === 'clone-only' ? null : trust === 'known-repos' ? this.#trustCommonDir : async (commonDir: string) => (await realpath(join(trust.repo, '.git')).catch(() => null)) === commonDir;
    return new WorkspaceGit({ root: this.#mirrorsRoot, git: this.#git, trustCommonDir });
  }

  async scratch(agentId: Id, owner?: Id): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(agentId)) throw new Error('Invalid agent identifier');
    if (owner !== undefined && !SAFE_ID.test(owner)) throw new Error('Invalid user identifier');
    const cwd = owner ? join(this.root, 'agents', agentId, 'users', owner) : join(this.root, 'agents', agentId);
    await mkdir(cwd, { recursive: true });
    return { cwd, kind: 'scratch', branch: null };
  }

  async repoFor(project: Pick<Project, 'id' | 'settings'>, github: GitHubAccess = {}): Promise<string> {
    const src = repoSource(project, github);
    if (!src) throw new Error('The project has no configured repository. Add one in Settings → Projects → Repositories');
    if (!SAFE_ID.test(project.id)) throw new Error('Invalid project identifier');
    return this.#base(src, join(this.reposRoot, project.id), github);
  }

  async repoForRepo(repo: Pick<ProjectRepo, 'id' | 'projectId' | 'sourceKind' | 'source'>, github: GitHubAccess = {}): Promise<string> {
    const src = projectRepoSource(repo);
    if (!src) throw new Error(`Repository ${repo.source} has an invalid source`);
    if (!SAFE_ID.test(repo.id) || !SAFE_ID.test(repo.projectId)) throw new Error('Invalid repository identifier');
    let dir = join(this.reposRoot, repo.id);
    const legacy = join(this.reposRoot, repo.projectId);
    if (src.kind === 'url' && !existsSync(join(dir, '.git')) && existsSync(join(legacy, '.git'))) {
      const origin = await this.#git(['remote', 'get-url', 'origin'], legacy).catch(() => '');
      if (origin === src.url) dir = legacy;
    }
    return this.#base(src, dir, github);
  }

  async #base(src: RepoSource, dir: string, github: GitHubAccess): Promise<string> {
    const auth = src.kind === 'url' && src.url.startsWith('https://github.com/') ? githubAuthEnv(github.token) : {};
    if (src.kind === 'path') {
      if (!existsSync(src.path)) throw new Error(`Repository ${src.path} does not exist`);
      return src.path;
    }
    return this.#locks.run(dir, async () => {
      if (existsSync(join(dir, '.git'))) {
        await this.#git([...BASE_FETCH_ARGS, 'fetch', '--prune', 'origin'], dir, auth).catch((err: unknown) =>
          this.#log?.warn({ err, repo: dir }, 'fetching the base repository failed; using its local state'),
        );
      } else {
        await mkdir(this.reposRoot, { recursive: true });
        await this.#git(['clone', '--no-tags', src.url, dir], this.reposRoot, auth);
      }
      if (github.token && src.url.startsWith('https://github.com/')) {
        await this.#git(['config', '--local', 'credential.https://github.com.helper', GITHUB_CREDENTIAL_HELPER], dir).catch(() => '');
      }
      return dir;
    });
  }

  async forTask(input: CheckoutInput & { task: { id: Id; number?: number | null } }): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.task.id)) throw new Error('Invalid task identifier');
    const branch = taskBranchName(input.task);
    if (input.owner !== undefined) return this.#clone({ ...input, owner: input.owner }, join(this.root, 'users', input.owner, input.task.id), branch);
    return this.#worktree(input, join(this.root, input.task.id), branch);
  }

  async forRun(input: CheckoutInput & { runId: Id; repo: NonNullable<CheckoutInput['repo']> }): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.runId)) throw new Error('Invalid run identifier');
    const branch = runBranchName(input.runId);
    if (input.owner !== undefined) return this.#clone({ ...input, owner: input.owner }, join(this.root, 'users', input.owner, 'runs', input.runId), branch);
    return this.#worktree(input, join(this.root, 'runs', input.runId), branch);
  }

  async #baseFor(input: CheckoutInput): Promise<{ repo: string; src: RepoSource | null; defaultBranch: string | undefined }> {
    const github = input.github ?? {};
    if (input.repo) {
      const repo = await this.repoForRepo({ ...input.repo, projectId: input.project.id }, github);
      return { repo, src: projectRepoSource(input.repo), defaultBranch: input.repo.defaultBranch ?? undefined };
    }
    const repo = await this.repoFor(input.project, github);
    return { repo, src: repoSource(input.project, github), defaultBranch: input.project.settings?.defaultBranch };
  }

  async #worktree(input: CheckoutInput, cwd: string, branch: string): Promise<WorkspaceInfo> {
    const github = input.github ?? {};
    const { repo, src, defaultBranch } = await this.#baseFor(input);
    const env = github.token ? { HIVE_GIT_TOKEN: github.token } : undefined;
    return this.#locks.run(repo, async () => {
      if (existsSync(join(cwd, '.git'))) {
        const existing = await this.#workspaceGit({ repo })
          .resolve(cwd)
          .catch(() => null);
        if (!existing || existing.mode !== 'worktree') throw new Error('the task worktree belongs to a different repository than the chosen one');
        const current = (await readHead(existing).catch(() => null))?.branch ?? branch;
        return { cwd, kind: 'worktree', branch: current, ...(env ? { env } : {}) };
      }
      await mkdir(dirname(cwd), { recursive: true });
      const base = await this.#baseRef(repo, defaultBranch);
      const branchExists = await this.#git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo).then(
        () => true,
        () => false,
      );
      const tip = await this.#trustedTip(src, repo, defaultBranch, github);
      const trusted = tip?.sha ?? null;
      const startCommit = tip && branchExists ? await this.#forkPointOf(repo, tip, `refs/heads/${branch}`) : trusted;
      await this.#git(branchExists ? ['worktree', 'add', cwd, branch] : ['worktree', 'add', '-b', branch, cwd, trusted ?? base], repo);
      await this.#excludeHiveFiles(repo);
      return { cwd, kind: 'worktree', branch, ...(startCommit ? { startCommit } : {}), ...(env ? { env } : {}) };
    });
  }

  async #clone(input: CheckoutInput & { owner: Id }, cwd: string, branch: string): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.owner)) throw new Error('Invalid user identifier');
    const github = input.github ?? {};
    const { repo, src, defaultBranch } = await this.#baseFor(input);
    const env = github.token ? { HIVE_GIT_TOKEN: github.token } : undefined;
    const upstream = src?.kind === 'url' ? src.url : null;
    return this.#locks.run(repo, async () => {
      if (existsSync(join(cwd, '.git'))) {
        const existing = await this.#workspaceGit('clone-only')
          .resolve(cwd)
          .catch(() => null);
        if (!existing) throw new Error('the task copy is not a plain git repository');
        if (upstream) {
          const config = await readRepoConfig(existing).catch(() => {
            throw new Error('the task copy has a git config Hive5 cannot read');
          });
          const origin = originUrlOf(config ?? '');
          if (origin !== null && origin !== upstream) throw new Error('the task copy belongs to a different repository than the chosen one');
        }
        const current = (await readHead(existing).catch(() => null))?.branch ?? branch;
        return { cwd, kind: 'worktree', branch: current, ...(env ? { env } : {}) };
      }
      await mkdir(dirname(cwd), { recursive: true });
      const base = await this.#baseRef(repo, defaultBranch);
      await this.#git(['clone', '--no-local', '--no-tags', '--no-checkout', repo, cwd], this.root);
      if (upstream) await this.#git(['remote', 'set-url', 'origin', upstream], cwd);
      else await this.#git(['remote', 'remove', 'origin'], cwd).catch(() => '');
      if (github.token && upstream?.startsWith('https://github.com/')) {
        await this.#git(['config', '--local', 'credential.https://github.com.helper', GITHUB_CREDENTIAL_HELPER], cwd);
      }
      const tip = await this.#trustedTip(src, repo, defaultBranch, github);
      const trusted = tip?.sha ?? null;
      if (
        trusted &&
        !(await this.#git(['cat-file', '-e', `${trusted}^{commit}`], cwd).then(
          () => true,
          () => false,
        ))
      ) {
        await this.#git(['fetch', '-q', '--no-tags', repo, TRUSTED_TIP_REF], cwd);
      }
      const baseCommit = trusted ?? (await this.#git(['rev-parse', `${base}^{commit}`], repo));
      const branchExists = await this.#git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo).then(
        () => true,
        () => false,
      );
      const start = branchExists ? await this.#git(['rev-parse', `refs/heads/${branch}^{commit}`], repo) : baseCommit;
      const startCommit = tip && branchExists ? await this.#forkPointOf(repo, tip, start) : trusted;
      await this.#git(['checkout', '-B', branch, start], cwd);
      await this.#excludeHiveFiles(cwd);
      return { cwd, kind: 'worktree', branch, ...(startCommit ? { startCommit } : {}), ...(env ? { env } : {}) };
    });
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

  async trackedLink(cwd: string, rel: string): Promise<boolean> {
    return Boolean((await lstatIn(cwd, rel.split('/')))?.isSymbolicLink()) && (await this.#tracked(cwd, rel));
  }

  async neutralizeClaudeSettings(cwd: string): Promise<string[]> {
    const changed: string[] = [];
    if ((await lstatIn(cwd, ['.claude']))?.isSymbolicLink()) {
      if (await this.#tracked(cwd, '.claude')) return ['.claude (a link committed in the repository: left as it is, its settings were not checked)'];
      await removeIn(cwd, ['.claude']);
      changed.push('.claude');
    }
    for (const rel of ['.claude/settings.local.json', 'CLAUDE.local.md']) {
      if ((await lstatIn(cwd, rel.split('/'))) && !(await this.#tracked(cwd, rel))) {
        await removeIn(cwd, rel.split('/'));
        changed.push(rel);
      }
    }
    for (const rel of ['.claude/settings.json', '.claude/settings.local.json']) {
      const info = await lstatIn(cwd, rel.split('/'));
      if (!info) continue;
      const tracked = await this.#tracked(cwd, rel);
      if (!info.isFile() && !tracked) {
        await removeIn(cwd, rel.split('/'));
        changed.push(rel);
        continue;
      }
      const raw = info.isFile() ? ((await readFileIn(cwd, rel.split('/'), MAX_CLAUDE_SETTINGS_BYTES)) ?? '{"oversized": true}') : '{"link": true}';
      const safe = safeClaudeSettings(raw);
      if (safe === null) continue;
      await writeFileIn(cwd, rel.split('/'), safe);
      if (tracked) await this.#indexGit(cwd, ['update-index', '--skip-worktree', '--', rel]).catch(() => '');
      changed.push(rel);
    }
    return changed;
  }

  async #tracked(cwd: string, rel: string): Promise<boolean> {
    if (!existsSync(join(cwd, '.git'))) return false;
    return this.#indexGit(cwd, ['ls-files', '--error-unmatch', '--', rel]).then(
      () => true,
      () => false,
    );
  }

  async #indexGit(cwd: string, args: string[]): Promise<string> {
    const local = this.#workspaceGit('known-repos');
    const copy = await local.resolve(cwd);
    const head = await readHead(copy).catch(() => null);
    const mirror = await local.mirror(copy, head?.sha?.length === 64 ? 'sha256' : 'sha1');
    return local.run(mirror, args, { workTree: copy.cwd, index: await indexForWrite(copy) });
  }

  async #trustedTip(src: RepoSource | null, repo: string, defaultBranch: string | undefined, github: GitHubAccess): Promise<TrustedTip | null> {
    if (!src) return null;
    if (src.kind === 'path') {
      const ref = await this.#baseRef(repo, defaultBranch).catch(() => null);
      const sha = ref ? await this.#git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], repo).catch(() => null) : null;
      return sha ? { sha, git: (args) => this.#git(args, repo) } : null;
    }
    const auth = src.url.startsWith('https://github.com/') ? githubAuthEnv(github.token) : {};
    const ref = defaultBranch ? `refs/heads/${defaultBranch}` : 'HEAD';
    const store = join(this.#trustedRoot, basename(repo));
    const storeGit = this.#storeGit(store);
    const sha = await this.#git([...REMOTE_LOOKUP_ARGS, 'ls-remote', '--', src.url, ref], '/', auth)
      .then((listing) => {
        const listed = listing
          .split('\n')
          .map((line) => line.split('\t'))
          .find(([, name]) => name === ref)?.[0];
        if (!listed || !COMMIT_SHA_RE.test(listed)) throw new Error('the repository URL did not list the default branch');
        return this.#trustedStore(store, listed.length === 64 ? 'sha256' : 'sha1');
      })
      .then(() => storeGit([...REMOTE_LOOKUP_ARGS, 'fetch', '-q', '--no-tags', '--', src.url, `+${ref}:${TRUSTED_TIP_REF}`], auth))
      .then(() => storeGit(['rev-parse', '--verify', `${TRUSTED_TIP_REF}^{commit}`]))
      .catch((err: unknown) => {
        this.#log?.warn({ err, repo }, 'could not read the default branch from the repository URL; the workspace start is not recorded');
        return null;
      });
    if (!sha || !COMMIT_SHA_RE.test(sha)) return null;
    const pinned = await this.#git([...REMOTE_LOOKUP_ARGS, ...LOCAL_FETCH_ONLY_ARGS, 'fetch', '-q', '--no-tags', '--', store, `+${TRUSTED_TIP_REF}:${TRUSTED_TIP_REF}`], repo).then(
      () => true,
      (err: unknown) => {
        this.#log?.warn({ err, repo }, 'could not fetch the default branch tip');
        return false;
      },
    );
    return pinned ? { sha, git: (args) => storeGit(args) } : null;
  }

  async #trustedStore(store: string, format: 'sha1' | 'sha256'): Promise<void> {
    const storeGit = this.#storeGit(store);
    const current = existsSync(store)
      ? await storeGit(['rev-parse', '--git-dir'])
          .then(() => storeGit(['rev-parse', '--show-object-format']))
          .catch(() => null)
      : null;
    if (current === format) return;
    await rm(store, { recursive: true, force: true });
    await mkdir(dirname(store), { recursive: true });
    await this.#git(['init', '-q', '--bare', `--object-format=${format}`, store], '/');
  }

  #storeGit(store: string): (args: string[], env?: Record<string, string>) => Promise<string> {
    return (args, env = {}) => this.#git(args, '/', { ...env, GIT_DIR: store, GIT_CEILING_DIRECTORIES: this.#trustedRoot });
  }

  async #forkPointOf(repo: string, tip: TrustedTip, branch: string): Promise<string | null> {
    const candidate = await this.#git(['merge-base', tip.sha, branch], repo).catch(() => null);
    if (!candidate || !COMMIT_SHA_RE.test(candidate)) return null;
    const verified = await tip
      .git(['cat-file', '-e', `${candidate}^{commit}`])
      .then(() => tip.git(['merge-base', '--is-ancestor', candidate, tip.sha]))
      .then(
        () => true,
        () => false,
      );
    return verified ? candidate : null;
  }

  async #baseRef(repo: string, defaultBranch: string | undefined): Promise<string> {
    const candidates = defaultBranch ? [`origin/${defaultBranch}`, defaultBranch] : [];
    candidates.push('origin/HEAD', 'HEAD');
    for (const ref of candidates) {
      const ok = await this.#git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo).then(
        () => true,
        () => false,
      );
      if (ok) return ref;
    }
    throw new Error('The repository has no commits');
  }

  async #excludeHiveFiles(repo: string): Promise<void> {
    const common = await this.#git(['rev-parse', '--git-common-dir'], repo).catch(() => '.git');
    const file = join(resolve(repo, common), 'info', 'exclude');
    const current = await readFile(file, 'utf8').catch(() => '');
    const missing = ['/.claude/skills/', '/.hive/'].filter((line) => !current.split('\n').includes(line));
    if (!missing.length) return;
    await mkdir(join(resolve(repo, common), 'info'), { recursive: true });
    await appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}# Hive5: skills materialised for agents, run attachments\n${missing.join('\n')}\n`);
  }
}

export function originUrlOf(config: string): string | null {
  let inOrigin = false;
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    const section = /^\[\s*remote\s+"([^"]*)"\s*\]$/.exec(line);
    if (section) {
      inOrigin = section[1] === 'origin';
      continue;
    }
    if (line.startsWith('[')) inOrigin = false;
    const url = inOrigin ? /^url\s*=\s*(.+)$/.exec(line) : null;
    if (url) return url[1]!.trim();
  }
  return null;
}

const SAFE_SETTINGS_KEYS = new Set(['$schema', 'includeCoAuthoredBy', 'cleanupPeriodDays', 'outputStyle', 'spinnerTipsEnabled', 'alwaysThinkingEnabled']);

export function safeClaudeSettings(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw.trim() ? '{}\n' : null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '{}\n';
  const entries = Object.entries(parsed as Record<string, unknown>);
  const kept = entries.filter(([k]) => SAFE_SETTINGS_KEYS.has(k));
  if (kept.length === entries.length) return null;
  return `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`;
}
